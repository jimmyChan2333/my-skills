/**
 * exceljs 懒加载辅助。
 *
 * exceljs 顶层静态 import 会拖慢所有命令的启动（实测 ~520ms），而只有
 * 读写 xlsx 的命令才真正需要它。改为使用点动态加载，并在模块级缓存
 * Promise，同一进程内多次调用只加载一次。
 */
let cached = null;

export async function loadExcelJS() {
  if (!cached) {
    cached = import("exceljs").then((m) => m.default);
  }
  return cached;
}
