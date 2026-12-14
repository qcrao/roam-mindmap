// 撤销分组账本。导图的一次操作可能是多次 Roam 写入（批量删除、粘贴、插入父主题…），
// 而 Roam 的 data.undo() 每次只撤一步（2026-12-14 实测：create / move / delete / reorderBlocks /
// update / fromMarkdown 都是一次调用 = 一步）。这里记下"导图最近几次操作各占几步"，⌘Z 一次撤整组。
//
// 安全原则：只要树发生了不是导图自己发起的变化（编辑文字、别处改动），账本立刻作废，
// 之后的 ⌘Z 退回 Roam 原生的"一次一步"，宁可少撤，绝不多撤。

export const LIMIT = 50; // Roam 撤销历史上限（实测）

export class UndoLedger {
  constructor() {
    this.undoStack = []; // 每项 = 该操作占的 Roam 撤销步数
    this.redoStack = [];
    this.expectChange = 0; // 自己发起、尚未被 watch 回调消化的写入次数
  }

  /** 记录一次导图操作（steps = 实际成功执行的写入次数）。 */
  record(steps) {
    if (steps > 0) {
      this.undoStack.push(steps);
      this.redoStack = [];
      // Roam 只留最近 50 步：更早的组可能只剩一半，丢掉它们（之后退回一次一步），绝不半撤
      let sum = 0;
      for (let i = this.undoStack.length - 1; i >= 0; i--) {
        sum += this.undoStack[i];
        if (sum > LIMIT) {
          this.undoStack = this.undoStack.slice(i + 1);
          break;
        }
      }
    }
  }

  /** 外部变化（编辑、别处改动）：作废账本。 */
  invalidate() {
    this.undoStack = [];
    this.redoStack = [];
  }

  /** ⌘Z：返回要调用几次 data.undo()，并把这组挪到 redo 栈。账本为空时 = 1（原生行为）。 */
  takeUndo() {
    const n = this.undoStack.pop();
    if (n == null) return { steps: 1, tracked: false };
    this.redoStack.push(n);
    return { steps: n, tracked: true };
  }

  /** ⌘⇧Z：同理。 */
  takeRedo() {
    const n = this.redoStack.pop();
    if (n == null) return { steps: 1, tracked: false };
    this.undoStack.push(n);
    return { steps: n, tracked: true };
  }
}
