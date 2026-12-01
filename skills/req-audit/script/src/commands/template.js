import fs from "node:fs";
import path from "node:path";
import { listProfiles } from "../profile.js";
import { profileRulesSlug } from "../rules/dimensions.js";
import {
  assertProfileSlug,
  PACKAGE_ROOT,
  DEFAULT_PENDING_ROOT,
  resolveInput,
  ensureDir,
  writeJson,
  makeRunDir,
} from "./context.js";

/** 打印模板画像差异（模板入库步骤①/②共用） */
export function printTemplateDiff(diff) {
  if (!diff) return;
  if (diff.firstFingerprint) {
    console.info("  与现有画像相比：已补记来源指纹（后续改版可自动识别变化）");
  } else if (!diff.shaChanged) {
    console.info("  与现有画像相比：文件未变化");
  } else {
    const fmt = (label, d) =>
      d.added.length || d.removed.length
        ? `  ${label}：+${d.added.length} / -${d.removed.length}${
            d.added.length ? `（新增：${d.added.slice(0, 3).join("、")}${d.added.length > 3 ? "…" : ""}）` : ""
          }`
        : null;
    console.info("  与现有画像相比：模板已变化");
    for (const line of [
      fmt("章", { added: diff.chaptersAdded, removed: diff.chaptersRemoved }),
      fmt("表", { added: diff.tablesAdded, removed: diff.tablesRemoved }),
      fmt("前置要素", { added: diff.frontAdded, removed: diff.frontRemoved }),
      diff.sectionsDelta ? `  节数量变化：${diff.sectionsDelta > 0 ? "+" : ""}${diff.sectionsDelta}` : null,
    ]) {
      if (line) console.info(line);
    }
  }
}

export function registerProfilesCommand(program) {
  // 类别一句话说明（试点前置补丁：类别推荐话术，FR-02）
  const PROFILE_DESC = {
    req: "讲系统做什么——功能、流程、数据、验收；绝大多数 PRD 选这个",
    "req-agent": "讲 AI 助手/智能体怎么工作——上下文边界、工具调用、决策权限、人机协作",
  };
  program
    .command("profiles")
    .description("列出类别档案（profile）及槽位状态（骨架/模板画像/排版规则集/分类规则）")
    .action(() => {
      const profiles = listProfiles(PACKAGE_ROOT);
      console.info("=".repeat(60));
      console.info("  类别档案（profiles/<slug>/：req / req-agent）");
      console.info("=".repeat(60));
      if (!profiles.length) {
        console.info("（尚无档案。目录：profiles/<slug>/，槽位：skeleton.md / template_profile.json / table_rules.md / ruleset.*.json / rules/*.md）");
        return;
      }
      for (const p of profiles) {
        console.info(`· ${p.name}（${p.slug}/）`);
        const desc = PROFILE_DESC[p.slug];
        if (desc) console.info(`    一句话: ${desc}`);
        for (const [slot, status] of Object.entries(p.slots)) {
          console.info(`    ${slot}: ${status}`);
        }
      }
      console.info(
        "用法：pda.cmd audit --input <文档> --profile 需求文档|Agent需求文档（也接受 req|req-agent）；需求文档域 --profile 必填（issues-add/report 校验缓存档案绑定），审查卡要求先问类别。",
      );
      console.info(
        "类别推荐：启动前 Agent 应按文档内容推荐类别并用上面对照两行向用户解释差异，经用户确认再开审；不确定宁可再问，不要猜。",
      );
    });
}

export function registerTemplateExtractCommand(program) {
  program
    .command("template-extract")
    .description(
      "模板入库步骤①（不写现网）：从类别模板 docx 提取章节结构/前置要素/应有表格 → 规则待入库/模板入库/<类>/<时间戳>/；加 --with-layout 同时生成排版规则集。核对后 template-apply 确认入库",
    )
    .requiredOption("-i, --input <path>", "模板 docx")
    .requiredOption("--profile <类>", "类别档案名（服务类 / 物品软件类）")
    .option("--tpl-version <v>", "模板版本号（写入画像与排版规则集，模板定版时填写）", "")
    .option(
      "--with-layout",
      "同时从该模板 docx 提取排版规则集（模板定版后使用；产物状态 draft）",
      false,
    )
    .option(
      "--out-root <dir>",
      "批次根目录（默认：仓库「规则待入库/模板入库/<类>/」；每次生成独立时间戳子目录，不覆盖旧批次）",
    )
    .action(async (opts) => {
      try {
        const name = String(opts.profile).trim();
        // 目录用英文 slug（service/software）；--profile 可传中文名或 slug
        const slug = assertProfileSlug(profileRulesSlug(name));
        const profileDir = path.join(PACKAGE_ROOT, "profiles", slug);
        if (!fs.existsSync(path.join(PACKAGE_ROOT, "profiles"))) {
          throw new Error(`档案根不存在：${path.join(PACKAGE_ROOT, "profiles")}`);
        }
        const input = resolveInput(opts.input);
        const {
          loadTemplateProfile,
          templateProfileFromDocx,
          diffTemplateProfiles,
          writeTemplateProfile,
          renderTemplateProfileMd,
          renderTableRuleMd,
        } = await import("../template_profile.js");
        const oldProfile = loadTemplateProfile(profileDir);

        const tpl = await templateProfileFromDocx(input, {
          category: name,
          version: opts.tplVersion || "",
        });
        const diff = diffTemplateProfiles(oldProfile, tpl);

        const stageBase = opts.outRoot
          ? path.resolve(opts.outRoot)
          : path.join(DEFAULT_PENDING_ROOT, "模板入库", slug);
        const stageDir = makeRunDir(stageBase);
        const { jsonPath, mdPath } = writeTemplateProfile(
          stageDir,
          tpl,
          renderTemplateProfileMd(tpl),
        );
        const ruleMdPath = path.join(stageDir, "table_rules.md");
        fs.writeFileSync(ruleMdPath, renderTableRuleMd(tpl), "utf-8");

        // 内嵌 Excel 基准摘要（模板未嵌入 → 审核时跳过附件结构比对）
        const tplAttN = (tpl.attachments || []).length;
        const tplSheetN = (tpl.attachments || []).reduce(
          (acc, a) => acc + (a.sheets || []).length,
          0,
        );

        console.info("=".repeat(60));
        console.info(`  模板入库 · ${name} · 步骤①生成待确认（未写现网）`);
        console.info("=".repeat(60));
        console.info(`✓ 模板：${tpl.source}`);
        console.info(
          `  章 ${tpl.counts.chapters} · 节 ${tpl.counts.sections} · 表 ${tpl.counts.tables} · 前置要素 ${tpl.frontKeys.length} 项`,
        );
        // 提取自检告警：让目录误判/列表误判/前置要素缺失当场暴露，不靠事后人工发现
        const warns = [];
        if (tpl.counts.chapters > 15) {
          warns.push(
            `一级章 ${tpl.counts.chapters} 个明显偏多：可能把目录条目或正文编号列表误判为章，请核对 template_profile.md「章节结构」`,
          );
        }
        const seenKeys = new Map();
        for (const c of tpl.chapters) seenKeys.set(c.key, (seenKeys.get(c.key) || 0) + 1);
        const dups = [...seenKeys.entries()].filter(([, n]) => n > 1);
        if (dups.length) {
          warns.push(`章标题重复 ${dups.length} 项（${dups.map(([k]) => k).join("、")}）：可能有目录条目混入`);
        }
        if (!tpl.frontKeys.length) {
          warns.push("前置要素 0 项：题注可能加空格或藏在表格内，请人工核对目录/文档属性/变更说明");
        } else if (!tpl.hasToc) {
          warns.push("目录未识别：若模板应有目录，请核对（TOC 域/加空格标题均应能识别）");
        }
        if (warns.length) {
          console.info("  ⚠ 自检告警：");
          for (const w of warns) console.info(`    · ${w}`);
        }
        console.info(`  版本：${tpl.version || "（未标注）"} · 指纹：${tpl.sourceSha1.slice(0, 12)}`);
        printTemplateDiff(diff);
        console.info(`  批次目录：${stageDir}`);
        console.info(`  画像：${jsonPath}`);
        console.info(`  说明：${mdPath}`);
        console.info(`  表结构规则：${ruleMdPath}`);
        console.info(
          tplAttN
            ? `  内嵌附件基准：${tplAttN} 个工作簿 / ${tplSheetN} 张 Sheet（审核时比对 Sheet 名与表头）`
            : "  内嵌附件基准：无（模板未嵌入 Excel → 审核不做附件表结构比对）",
        );
        console.info(`  （现网档案未修改：${profileDir}）`);

        const files = [
          "template_profile.json",
          "template_profile.md",
          "table_rules.md",
        ];
        if (opts.withLayout) {
          const { writeLayoutExcelFromSample } = await import("../layout_from_sample.js");
          const xlsx = path.join(stageDir, "layout_checklist.xlsx");
          const x = await writeLayoutExcelFromSample({
            input,
            outExcel: xlsx,
            templateName: "默认",
          });
          const { buildLayoutRulesetFromExcel } = await import("../layout_from_excel.js");
          const built = await buildLayoutRulesetFromExcel({
            input: xlsx,
            outPath: stageDir,
            status: "draft",
            version: tpl.version,
          });
          for (const w of built.written) {
            try {
              const obj = JSON.parse(fs.readFileSync(w.path, "utf-8"));
              obj.status = "draft";
              obj.source_template = tpl.source;
              obj.source_sha1 = tpl.sourceSha1;
              obj.template_version = tpl.version || "";
              fs.writeFileSync(w.path, `${JSON.stringify(obj, null, 2)}\n`, "utf-8");
            } catch {
              /* keep raw */
            }
          }
          files.push("layout_checklist.xlsx", ...built.written.map((w) => path.basename(w.path)));
          console.info(
            `✓ 排版规则集：${built.written.map((w) => path.basename(w.path)).join("、")}（draft · 来源指纹已记录）`,
          );
          console.info(`  排版核对表：${x.outExcel}`);
          console.info(`  角色：${x.roleKeys.join(", ") || "（无）"}`);
        } else {
          console.info("  排版规则集：本次未生成（需要时加 --with-layout）");
        }

        writeJson(path.join(stageDir, "_manifest.json"), {
          type: "template",
          category: name,
          slug,
          template: tpl.source,
          sourceSha1: tpl.sourceSha1,
          version: tpl.version || "",
          withLayout: !!opts.withLayout,
          createdAt: new Date().toISOString(),
          files,
          warnings: warns,
        });

        console.info("-".repeat(60));
        console.info("  待确认：请核对批次目录中的 template_profile.md / table_rules.md / 核对表");
        console.info(`  确认入库：pda.cmd template-apply --pending "${stageDir}"`);
        console.info("  不确认：直接保留或删除该批次目录，现网档案不受影响；每次运行都会新建时间戳目录。");
      } catch (err) {
        console.error(err.message || err);
        process.exitCode = 1;
      }
    });
}

export function registerTemplateApplyCommand(program) {
  program
    .command("template-apply")
    .description(
      "模板入库步骤②确认入库：把已核对的时间戳批次写入 profiles/<类>/（人工确认后执行）",
    )
    .option("-p, --pending <dir>", "待确认批次目录（template-extract 输出的时间戳目录）")
    .option("--profile <类>", "类别（省略则读批次清单；仅传类别时取该类最新批次）")
    .option("--pending-root <dir>", "规则待入库根（定位最新批次用）", DEFAULT_PENDING_ROOT)
    .action(async (opts) => {
      await runTemplateApplyCommand(opts);
    });
}

export function readTemplateManifest(dir) {
  const p = path.join(path.resolve(dir), "_manifest.json");
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return null;
  }
}

/** 列出某类别的模板批次目录（按目录名排序，最后一个是新批次） */
export function listTemplateBatches(pendingRoot, slug) {
  const base = path.join(path.resolve(pendingRoot), "模板入库", slug);
  if (!fs.existsSync(base)) return [];
  return fs
    .readdirSync(base)
    .filter((n) => fs.statSync(path.join(base, n)).isDirectory())
    .sort()
    .map((n) => path.join(base, n));
}

export async function runTemplateApplyCommand(opts) {
  try {
    let stageDir = opts.pending ? path.resolve(opts.pending) : null;
    let manifest = stageDir ? readTemplateManifest(stageDir) : null;
    let slug = manifest?.slug || null;

    if (!stageDir) {
      if (!opts.profile) {
        throw new Error(
          "请指定 --pending <批次目录>，或传 --profile <类> 以取该类最新批次",
        );
      }
      slug = assertProfileSlug(profileRulesSlug(String(opts.profile).trim()));
      const batches = listTemplateBatches(opts.pendingRoot || DEFAULT_PENDING_ROOT, slug);
      if (!batches.length) {
        throw new Error(
          `没有待确认的模板批次：${path.join(path.resolve(opts.pendingRoot || DEFAULT_PENDING_ROOT), "模板入库", slug)}`,
        );
      }
      stageDir = batches[batches.length - 1];
      manifest = readTemplateManifest(stageDir);
    }

    if (!manifest) throw new Error(`批次缺少 _manifest.json：${stageDir}`);
    slug = manifest.slug ? assertProfileSlug(manifest.slug) : slug;
    if (!slug) throw new Error("批次清单缺少类别（slug），无法确定入库目标");

    const name = manifest.category || slug;
    const profileDir = path.join(PACKAGE_ROOT, "profiles", slug);
    const stagedJson = path.join(stageDir, "template_profile.json");
    if (!fs.existsSync(stagedJson)) {
      throw new Error(`批次缺少 template_profile.json：${stageDir}`);
    }
    const newProfile = JSON.parse(fs.readFileSync(stagedJson, "utf-8"));
    const { loadTemplateProfile, diffTemplateProfiles } = await import(
      "../template_profile.js"
    );
    const oldProfile = loadTemplateProfile(profileDir);
    const diff = diffTemplateProfiles(oldProfile, newProfile);

    console.info("=".repeat(60));
    console.info(`  模板入库 · ${name} · 步骤②确认写入现网`);
    console.info("=".repeat(60));
    console.info(`  批次：${stageDir}`);
    console.info(`  目标：${profileDir}`);
    printTemplateDiff(diff);

    const known = [
      "template_profile.json",
      "template_profile.md",
      "table_rules.md",
      "layout_checklist.xlsx",
    ];
    const files = fs
      .readdirSync(stageDir)
      .filter((n) => known.includes(n) || /^ruleset\..+\.json$/i.test(n));
    if (!files.length) throw new Error(`批次没有可入库文件：${stageDir}`);

    ensureDir(profileDir);
    // 提交前把将被覆盖的现网文件备份到批次 _rollback/；任一复制失败按清单还原（S7）
    const rollbackDir = path.join(stageDir, "_rollback");
    const backedUp = [];
    for (const n of files) {
      const dest = path.join(profileDir, n);
      if (fs.existsSync(dest)) {
        fs.mkdirSync(rollbackDir, { recursive: true });
        fs.copyFileSync(dest, path.join(rollbackDir, n));
        backedUp.push(n);
      }
    }
    try {
      for (const n of files) {
        fs.copyFileSync(path.join(stageDir, n), path.join(profileDir, n));
        console.info(`✓ 写入 ${n}`);
      }
    } catch (err) {
      for (const n of backedUp) {
        try {
          fs.copyFileSync(path.join(rollbackDir, n), path.join(profileDir, n));
          console.warn(`· 已还原现网文件：${n}`);
        } catch {
          console.error(`✗ 还原失败，请手工检查：${path.join(profileDir, n)}`);
        }
      }
      throw err;
    }

    if (!files.some((n) => /^ruleset\..+\.json$/i.test(n))) {
      console.info("· 本批次未含排版规则集：现网已有排版规则保持不变");
    }

    writeJson(path.join(stageDir, "_applied.json"), {
      appliedAt: new Date().toISOString(),
      target: profileDir,
      files,
    });
    console.info("-".repeat(60));
    console.info("完成：现网档案已更新；下一篇 audit --profile 将使用新模板规则。");
  } catch (err) {
    console.error(err.message || err);
    process.exitCode = 1;
  }
}
