import { withDatabase, type TutorDatabase } from "../adapter/outbound/persistence/database.js";
import { abandonExpiredPending, abandonPendingByThread, commitPendingDrafts, type DraftRollback } from "../adapter/outbound/persistence/diagrams.js";
import type { AuditSink } from "../application/port/audit-sink.js";
import { broadcast } from "../events.js";

/** 图草稿过期或被放弃后，界面显示的统一提示。 */
export const DIAGRAM_RECOVERED_MESSAGE = "状态异常，已恢复为上一版本";

/** 图草稿已回滚/删除后：记审计并通知界面。 */
export function reportRecoveredDrafts(repositoryId: string, recovered: readonly DraftRollback[], audit?: AuditSink, reason = "abandoned"): void {
  if (!recovered.length) return;
  for (const draft of recovered) {
    audit?.append("diagram_recovered", { diagram: draft.diagramId, name: draft.name, deleted: draft.deleted, reason });
  }
  const cleared = new Set(recovered.map((draft) => draft.threadId).filter(Boolean));
  broadcast({
    type: "diagram_recovered",
    payload: {
      repositoryId,
      message: DIAGRAM_RECOVERED_MESSAGE,
      diagramIds: recovered.map((draft) => draft.diagramId),
      deletedIds: recovered.filter((draft) => draft.deleted).map((draft) => draft.diagramId),
      clearedThreadIds: [...cleared]
    }
  });
}

/** 放弃该线程上的图草稿；有草稿时同时清掉它的检查点，避免之后重发再续跑。 */
export function abandonThreadDiagramDrafts(database: TutorDatabase, repositoryId: string, threadId: string, audit?: AuditSink, reason = "abandoned"): DraftRollback[] {
  const recovered = abandonPendingByThread(database, repositoryId, threadId);
  if (recovered.length) {
    database.checkpoints.clearThread(threadId);
    reportRecoveredDrafts(repositoryId, recovered, audit, reason);
  }
  return recovered;
}

/** 清理超过保留时长的图草稿并回滚（读图/写几何/启动等入口调用）。 */
export function settleExpiredDiagramDrafts(database: TutorDatabase, repositoryId: string, audit?: AuditSink, now = Date.now()): DraftRollback[] {
  const recovered = abandonExpiredPending(database, repositoryId, now);
  if (recovered.length) {
    for (const threadId of new Set(recovered.map((draft) => draft.threadId).filter(Boolean))) database.checkpoints.clearThread(threadId);
    reportRecoveredDrafts(repositoryId, recovered, audit, "expired");
  }
  return recovered;
}

/** 正常结束的回合：把该线程的草稿各提交成一版。 */
export function commitThreadDiagramDrafts(database: TutorDatabase, repositoryId: string, threadId: string): ReturnType<typeof commitPendingDrafts> {
  return commitPendingDrafts(database, repositoryId, threadId);
}

export function settleExpiredDraftsForRepository(repositoryPath: string, repositoryId: string, audit?: AuditSink): void {
  withDatabase(repositoryPath, (database) => settleExpiredDiagramDrafts(database, repositoryId, audit));
}

export function clearThreadCheckpointsForRepository(repositoryPath: string, threadId: string): void {
  withDatabase(repositoryPath, (database) => { database.checkpoints.clearThread(threadId); });
}

export function clearThreadAndAbandonDrafts(repositoryPath: string, repositoryId: string, threadId: string, audit?: AuditSink, reason = "abandoned"): void {
  withDatabase(repositoryPath, (database) => {
    database.checkpoints.clearThread(threadId);
    abandonThreadDiagramDrafts(database, repositoryId, threadId, audit, reason);
  });
}
