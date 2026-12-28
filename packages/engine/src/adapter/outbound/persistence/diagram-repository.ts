import type Database from "better-sqlite3";

/** 一张图的行形状；`payload` 存整份图的 JSON。 */
export interface DiagramRow {
  name: string;
  source: string;
  createdAt: number;
  updatedAt: number;
  payload: string;
}

/** 清单行：比单张多一个 `diagramId`。 */
export interface DiagramListRow extends DiagramRow {
  diagramId: string;
}

/** 回合草稿行：baselineJson 为 null 表示这张图本轮新建（放弃时删图）。 */
export interface DiagramPendingRow {
  repositoryId: string;
  diagramId: string;
  threadId: string;
  baselineJson: string | null;
  notesJson: string;
  startedAt: number;
  updatedAt: number;
}

/** 表 `diagram` 的语句层；列一律 `AS` 成驼峰名以对上返回类型的键名。 */
export class DiagramRepository {
  constructor(private readonly db: Database.Database) {}

  /** 一仓的所有图，最近更新在前。 */
  list(repositoryId: string): DiagramListRow[] {
    return this.db.prepare("SELECT diagram_id AS diagramId, name, source, created_at AS createdAt, updated_at AS updatedAt, payload FROM diagram WHERE repository_id = ? ORDER BY updated_at DESC").all(repositoryId) as DiagramListRow[];
  }

  byId(repositoryId: string, diagramId: string): DiagramRow | undefined {
    return this.db.prepare("SELECT name, source, created_at AS createdAt, updated_at AS updatedAt, payload FROM diagram WHERE repository_id = ? AND diagram_id = ?").get(repositoryId, diagramId) as DiagramRow | undefined;
  }

  put(repositoryId: string, diagramId: string, row: { name: string; source: string; createdAt: number; updatedAt: number; payload: unknown }): void {
    this.db.prepare("INSERT OR REPLACE INTO diagram(repository_id, diagram_id, name, source, created_at, updated_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(repositoryId, diagramId, row.name, row.source, row.createdAt, row.updatedAt, JSON.stringify(row.payload));
  }

  remove(repositoryId: string, diagramId: string): void {
    this.db.prepare("DELETE FROM diagram WHERE repository_id = ? AND diagram_id = ?").run(repositoryId, diagramId);
  }

  /** 该图当前回合的草稿元数据；没有草稿返回 undefined。 */
  pendingForDiagram(repositoryId: string, diagramId: string): DiagramPendingRow | undefined {
    return this.db.prepare("SELECT repository_id AS repositoryId, diagram_id AS diagramId, thread_id AS threadId, baseline_json AS baselineJson, notes_json AS notesJson, started_at AS startedAt, updated_at AS updatedAt FROM diagram_pending WHERE repository_id = ? AND diagram_id = ?")
      .get(repositoryId, diagramId) as DiagramPendingRow | undefined;
  }

  pendingByThread(repositoryId: string, threadId: string): DiagramPendingRow[] {
    return this.db.prepare("SELECT repository_id AS repositoryId, diagram_id AS diagramId, thread_id AS threadId, baseline_json AS baselineJson, notes_json AS notesJson, started_at AS startedAt, updated_at AS updatedAt FROM diagram_pending WHERE repository_id = ? AND thread_id = ? ORDER BY started_at ASC")
      .all(repositoryId, threadId) as DiagramPendingRow[];
  }

  pendingByRepository(repositoryId: string): DiagramPendingRow[] {
    return this.db.prepare("SELECT repository_id AS repositoryId, diagram_id AS diagramId, thread_id AS threadId, baseline_json AS baselineJson, notes_json AS notesJson, started_at AS startedAt, updated_at AS updatedAt FROM diagram_pending WHERE repository_id = ? ORDER BY started_at ASC")
      .all(repositoryId) as DiagramPendingRow[];
  }

  putPending(row: DiagramPendingRow): void {
    this.db.prepare("INSERT OR REPLACE INTO diagram_pending(repository_id, diagram_id, thread_id, baseline_json, notes_json, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(row.repositoryId, row.diagramId, row.threadId, row.baselineJson, row.notesJson, row.startedAt, row.updatedAt);
  }

  removePending(repositoryId: string, diagramId: string): void {
    this.db.prepare("DELETE FROM diagram_pending WHERE repository_id = ? AND diagram_id = ?").run(repositoryId, diagramId);
  }
}
