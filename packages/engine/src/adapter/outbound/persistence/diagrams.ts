import type { Diagram, DiagramBody, DiagramSummary, DiagramVersion } from "@codebase-tutor/domain";
import { buildDiagram, DIAGRAM_VERSION_LIMIT, diagramId, normalizeDiagramName } from "@codebase-tutor/domain";
import { id } from "@codebase-tutor/platform";

import type { TutorDatabase } from "./database.js";

/** 画布上的一张图的读写口（表 `diagram`，一行 = 一张图）；建图规则在 `@codebase-tutor/domain` 的 diagram.ts。
    几何写入不存版本，结构写入每次存一版，回滚不存（只是把当前指回已有的一版）；`versions` 旧→新，超过 `DIAGRAM_VERSION_LIMIT` 丢最旧的一版。 */

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

interface ParsedRow { body: DiagramBody; versions: DiagramVersion[] }

/** 读一行；结构解析不出来当作没有这张图。 */
function parseRow(row: { payload: string }): ParsedRow | undefined {
  try {
    const parsed = JSON.parse(row.payload) as DiagramBody & { versions?: unknown };
    if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges) || !Array.isArray(parsed.groups)) return undefined;
    const versions = Array.isArray(parsed.versions)
      ? (parsed.versions as DiagramVersion[]).filter((version) => typeof version?.at === "string" && Array.isArray(version?.body?.nodes))
      : [];
    return { body: { groups: parsed.groups, nodes: parsed.nodes, edges: parsed.edges }, versions };
  } catch {
    return undefined;
  }
}

function put(database: TutorDatabase, diagram: Diagram): void {
  database.diagrams.put(diagram.repositoryId, diagram.id, {
    name: diagram.name,
    source: diagram.source,
    createdAt: Date.parse(diagram.createdAt) || Date.now(),
    updatedAt: Date.parse(diagram.updatedAt) || Date.now(),
    payload: { ...diagram.body, versions: diagram.versions }
  });
}

export function readDiagram(database: TutorDatabase, repositoryId: string, diagramId: string): Diagram | undefined {
  const row = database.diagrams.byId(repositoryId, diagramId);
  const parsed = row ? parseRow(row) : undefined;
  if (!row || !parsed) return undefined;
  return {
    repositoryId,
    id: diagramId,
    name: row.name,
    source: row.source === "agent" ? "agent" : "me",
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    versions: parsed.versions,
    body: parsed.body
  };
}

/** 图库列表：只回摘要，不含图体结构。 */
export function listDiagrams(database: TutorDatabase, repositoryId: string): DiagramSummary[] {
  const out: DiagramSummary[] = [];
  for (const row of database.diagrams.list(repositoryId)) {
    const parsed = parseRow(row);
    if (!parsed) continue;
    out.push({
      id: row.diagramId,
      name: row.name,
      source: row.source === "agent" ? "agent" : "me",
      updatedAt: new Date(row.updatedAt).toISOString(),
      nodes: parsed.body.nodes.length,
      edges: parsed.body.edges.length,
      versions: parsed.versions.length
    });
  }
  return out;
}

/** 新建空白图并落盘；空白图不存第一版。 */
export function createBlankDiagram(database: TutorDatabase, repositoryId: string, name?: string): Diagram {
  const diagram = buildDiagram(repositoryId, { id: diagramId(id()), name: uniqueDiagramName(database, repositoryId, normalizeDiagramName(name) || "未命名图"), source: "me" });
  put(database, diagram);
  return diagram;
}

/** 同名就加序号：`系统分层总览` → `系统分层总览（2）`；图库内名字唯一。 */
export function uniqueDiagramName(database: TutorDatabase, repositoryId: string, wanted: string): string {
  const taken = new Set(listDiagrams(database, repositoryId).map((item) => item.name));
  if (!taken.has(wanted)) return wanted;
  let index = 2;
  while (taken.has(`${wanted}（${index}）`)) index += 1;
  return `${wanted}（${index}）`;
}

/** 结构落盘并追加一版；`note` 截到 120 字。 */
export function applyStructure(database: TutorDatabase, diagram: Diagram, body: DiagramBody, note: string): Diagram {
  const at = new Date().toISOString();
  const versions = [...diagram.versions, { at, note: note.slice(0, 120), body: clone(body) }];
  const next: Diagram = { ...diagram, body: clone(body), versions: versions.slice(-DIAGRAM_VERSION_LIMIT), updatedAt: at };
  put(database, next);
  return next;
}

/** 首次落盘一张画好的图，同时记为第一版。 */
export function insertDrawnDiagram(database: TutorDatabase, diagram: Diagram): Diagram {
  return applyStructure(database, diagram, diagram.body, "agent 初版");
}

/** 回合冲草稿的保留时长：与回合检查点一致（6 小时）；过期即回滚。 */
export const DIAGRAM_PENDING_TTL_MS = 6 * 60 * 60 * 1000;

export interface DraftRollback {
  diagramId: string;
  name: string;
  threadId: string;
  deleted: boolean;
}

function pendingNotes(notesJson: string): string[] {
  try {
    const parsed = JSON.parse(notesJson) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function noteSummary(notes: readonly string[]): string {
  const unique = [...new Set(notes.filter((note) => note.trim()))];
  const joined = unique.join("；") || "agent 修改";
  return joined.slice(0, 120);
}

/** 回合内改图：写工作体并记录草稿；第一次改动时把改前 body 记为基线。 */
export function writeDraftStructure(database: TutorDatabase, diagram: Diagram, body: DiagramBody, note: string, threadId: string): Diagram {
  const at = Date.now();
  const existing = database.diagrams.pendingForDiagram(diagram.repositoryId, diagram.id);
  database.diagrams.putPending({
    repositoryId: diagram.repositoryId,
    diagramId: diagram.id,
    threadId: existing?.threadId ?? threadId,
    baselineJson: existing ? existing.baselineJson : JSON.stringify(diagram.body),
    notesJson: JSON.stringify([...pendingNotes(existing?.notesJson ?? "[]"), note].slice(-40)),
    startedAt: existing?.startedAt ?? at,
    updatedAt: at
  });
  const next: Diagram = { ...diagram, body: clone(body), updatedAt: new Date(at).toISOString() };
  put(database, next);
  return next;
}

/** 回合内新建图：先写图库并挂空基线草稿，正常结束才落 "agent 初版"，放弃时删图。 */
export function insertDraftDiagram(database: TutorDatabase, diagram: Diagram, note: string, threadId: string): Diagram {
  const at = Date.now();
  const next: Diagram = { ...diagram, body: clone(diagram.body), updatedAt: new Date(at).toISOString() };
  put(database, next);
  database.diagrams.putPending({
    repositoryId: diagram.repositoryId,
    diagramId: diagram.id,
    threadId,
    baselineJson: null,
    notesJson: JSON.stringify([note]),
    startedAt: at,
    updatedAt: at
  });
  return next;
}

function rollbackPendingRow(database: TutorDatabase, row: { repositoryId: string; diagramId: string; threadId: string; baselineJson: string | null }): DraftRollback {
  database.diagrams.removePending(row.repositoryId, row.diagramId);
  const diagram = readDiagram(database, row.repositoryId, row.diagramId);
  if (!diagram) return { diagramId: row.diagramId, name: "", threadId: row.threadId, deleted: true };
  if (row.baselineJson === null) {
    database.diagrams.remove(row.repositoryId, row.diagramId);
    return { diagramId: row.diagramId, name: diagram.name, threadId: row.threadId, deleted: true };
  }
  const baseline = JSON.parse(row.baselineJson) as DiagramBody;
  put(database, { ...diagram, body: clone(baseline), updatedAt: new Date().toISOString() });
  return { diagramId: row.diagramId, name: diagram.name, threadId: row.threadId, deleted: false };
}

/** 回合正常结束：把该线程名下所有草稿各提交成一版；无净变化的草稿直接清掉。 */
export function commitPendingDrafts(database: TutorDatabase, repositoryId: string, threadId: string): { diagramId: string; name: string; committed: boolean }[] {
  const out: { diagramId: string; name: string; committed: boolean }[] = [];
  for (const row of database.diagrams.pendingByThread(repositoryId, threadId)) {
    database.diagrams.removePending(repositoryId, row.diagramId);
    const diagram = readDiagram(database, repositoryId, row.diagramId);
    if (!diagram) continue;
    const at = new Date().toISOString();
    const baseline = row.baselineJson === null ? null : (JSON.parse(row.baselineJson) as DiagramBody);
    const changed = baseline === null || JSON.stringify(baseline) !== JSON.stringify(diagram.body);
    if (!changed) {
      out.push({ diagramId: row.diagramId, name: diagram.name, committed: false });
      continue;
    }
    const note = baseline === null ? "agent 初版" : noteSummary(pendingNotes(row.notesJson));
    const versions = [...diagram.versions, { at, note, body: clone(diagram.body) }].slice(-DIAGRAM_VERSION_LIMIT);
    put(database, { ...diagram, versions, updatedAt: at });
    out.push({ diagramId: row.diagramId, name: diagram.name, committed: true });
  }
  return out;
}

/** 放弃该线程的全部草稿：已有图回滚到基线，本轮新建的图删除。 */
export function abandonPendingByThread(database: TutorDatabase, repositoryId: string, threadId: string): DraftRollback[] {
  return database.diagrams.pendingByThread(repositoryId, threadId).map((row) => rollbackPendingRow(database, row));
}

/** 清掉所有超过保留时长的草稿并回滚。 */
export function abandonExpiredPending(database: TutorDatabase, repositoryId: string, now = Date.now()): DraftRollback[] {
  return database.diagrams.pendingByRepository(repositoryId)
    .filter((row) => row.updatedAt + DIAGRAM_PENDING_TTL_MS <= now)
    .map((row) => rollbackPendingRow(database, row));
}

/** 图被删除或恢复版本时丢弃其上草稿。 */
export function dropPendingForDiagram(database: TutorDatabase, repositoryId: string, diagramId: string): void {
  database.diagrams.removePending(repositoryId, diagramId);
}

/** 改名不动结构，不存版本；名字未变或为空返回 `undefined`。 */
export function renameDiagram(database: TutorDatabase, diagram: Diagram, name: string): Diagram | undefined {
  const next = normalizeDiagramName(name);
  if (!next || next === diagram.name) return undefined;
  const renamed: Diagram = { ...diagram, name: next, updatedAt: new Date().toISOString() };
  put(database, renamed);
  return renamed;
}

/** 只改节点的 x/y：不碰 versions，不推 updatedAt。 */
/** 分组位移只平移锚点框，成员节点由 positions 单独给；框内节点归属不在这里重算。 */
export function saveGeometry(database: TutorDatabase, diagram: Diagram, positions: { id: string; x: number; y: number }[], groupPositions: { id: string; x: number; y: number }[] = []): Diagram {
  const byId = new Map(positions.map((item) => [item.id, item]));
  const nodes = diagram.body.nodes.map((node) => {
    const moved = byId.get(node.id);
    if (!moved) return node;
    const x = Number.isFinite(moved.x) ? Math.max(0, Math.round(moved.x)) : node.x;
    const y = Number.isFinite(moved.y) ? Math.max(0, Math.round(moved.y)) : node.y;
    return x === node.x && y === node.y ? node : { ...node, x, y };
  });
  const groupById = new Map(groupPositions.map((item) => [item.id, item]));
  const groups = diagram.body.groups.map((group) => {
    const moved = groupById.get(group.id);
    if (!moved || !Number.isFinite(moved.x) || !Number.isFinite(moved.y)) return group;
    return { ...group, x: Math.max(0, Math.round(moved.x)), y: Math.max(0, Math.round(moved.y)) };
  });
  const next: Diagram = { ...diagram, body: { ...diagram.body, nodes, groups } };
  put(database, next);
  return next;
}

/** 恢复到某一版，不追加版本条目；当前结构已经是这一版时直接返回原图。 */
export function restoreVersion(database: TutorDatabase, diagram: Diagram, index: number): Diagram | undefined {
  const version = diagram.versions[index];
  if (!version) return undefined;
  // 恢复版本等于放弃未提交的回合草稿。
  database.diagrams.removePending(diagram.repositoryId, diagram.id);
  // 版本是结构快照：回滚不改结构，只把当前内容指回已有的一版，不再追加条目——追加会挤掉上限。
  if (JSON.stringify(version.body) === JSON.stringify(diagram.body)) return diagram;
  const next: Diagram = { ...diagram, body: clone(version.body), updatedAt: new Date().toISOString() };
  put(database, next);
  return next;
}

export function deleteDiagram(database: TutorDatabase, diagram: Diagram): void {
  database.diagrams.removePending(diagram.repositoryId, diagram.id);
  database.diagrams.remove(diagram.repositoryId, diagram.id);
}

/** 交出绑定单个仓的图画存取口。 */
export function diagramStoreFor(database: TutorDatabase, repositoryId: string) {
  return {
    list: () => listDiagrams(database, repositoryId),
    read: (diagramId: string) => readDiagram(database, repositoryId, diagramId),
    uniqueName: (wanted: string) => uniqueDiagramName(database, repositoryId, wanted),
    insert: (diagram: Diagram) => insertDrawnDiagram(database, diagram),
    applyStructure: (diagram: Diagram, body: DiagramBody, note: string) => applyStructure(database, diagram, body, note),
    writeDraft: (diagram: Diagram, body: DiagramBody, note: string, threadId: string) => writeDraftStructure(database, diagram, body, note, threadId),
    insertDraft: (diagram: Diagram, note: string, threadId: string) => insertDraftDiagram(database, diagram, note, threadId),
    pendingThread: (diagramId: string) => database.diagrams.pendingForDiagram(repositoryId, diagramId)?.threadId,
    createBlank: (name?: string) => createBlankDiagram(database, repositoryId, name),
    rename: (diagram: Diagram, name: string) => renameDiagram(database, diagram, name),
    saveGeometry: (diagram: Diagram, positions: readonly { id: string; x: number; y: number }[], groupPositions?: readonly { id: string; x: number; y: number }[]) => saveGeometry(database, diagram, [...positions], groupPositions ? [...groupPositions] : []),
    restore: (diagram: Diagram, index: number) => restoreVersion(database, diagram, index),
    delete: (diagram: Diagram) => deleteDiagram(database, diagram)
  };
}
