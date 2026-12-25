import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskItem } from '../types/project.js';
import {
  buildFilteredTaskTree,
  summarizeChildGroupSignals,
} from './taskSignals.js';
import {
  buildSortedFlatTaskList,
  compareTasksByNaturalCode,
  compareTasksByPriority,
  getRecentActivityTasks,
  getTaskPriorityTier,
  hasAnyValidCreatedAt,
  isTaskInRecentActivity,
  normalizeVietnameseSearchText,
  sortFilteredTaskGroups,
} from './taskActivity.js';

function makeTask(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: overrides.id ?? 'task_1',
    displayCode: overrides.displayCode ?? '1',
    parentId: overrides.parentId ?? null,
    sortOrder: overrides.sortOrder ?? 1,
    title: overrides.title ?? 'Công việc mẫu',
    categoryId: overrides.categoryId ?? 'cat_1',
    category: overrides.category ?? 'Nghiên cứu',
    assignees: overrides.assignees ?? ['Thành viên A'],
    assigneeUids: overrides.assigneeUids ?? ['mem_a'],
    status: overrides.status !== undefined ? overrides.status : 'Đang làm',
    nextStep:
      overrides.nextStep !== undefined ? overrides.nextStep : 'Tiếp tục rà soát',
    dueDate: overrides.dueDate !== undefined ? overrides.dueDate : '2026-12-30',
    createdAt: overrides.createdAt !== undefined ? overrides.createdAt : null,
    updatedAt: overrides.updatedAt !== undefined ? overrides.updatedAt : null,
    updatedBy: overrides.updatedBy ?? null,
    version: overrides.version ?? 1,
    referenceLinks: overrides.referenceLinks ?? [],
    resultLinks: overrides.resultLinks ?? [],
    notes: overrides.notes ?? null,
    reviewFlags: overrides.reviewFlags ?? [],
    archivedAt: overrides.archivedAt ?? null,
    archivedBy: overrides.archivedBy ?? null,
    isTestRecord: overrides.isTestRecord ?? false,
  };
}

// 2026-12-25 10:00:00 Asia/Ho_Chi_Minh = 2026-12-25T03:00:00.000Z
const REF_NOW = new Date('2026-12-25T03:00:00.000Z');

test('Recent updates: task code 100 updated newer than code 1 appears first; strictly capped at 3 items', () => {
  const tasks = [
    makeTask({
      id: 't1',
      displayCode: '1',
      updatedAt: '2026-12-25T01:00:00.000Z', // 2h ago
    }),
    makeTask({
      id: 't100',
      displayCode: '100',
      updatedAt: '2026-12-25T02:55:00.000Z', // 5m ago
    }),
    makeTask({
      id: 't2',
      displayCode: '2',
      updatedAt: '2026-12-25T02:30:00.000Z', // 30m ago
    }),
    makeTask({
      id: 't3',
      displayCode: '3',
      updatedAt: '2026-12-25T02:00:00.000Z', // 1h ago
    }),
    makeTask({
      id: 't4',
      displayCode: '4',
      updatedAt: '2026-12-25T00:00:00.000Z', // 3h ago
    }),
  ];

  const top3 = getRecentActivityTasks(tasks, REF_NOW, { limit: 3 });
  assert.equal(top3.length, 3);
  assert.deepEqual(
    top3.map((i) => i.task.displayCode),
    ['100', '2', '3']
  );
  assert.equal(top3[0].relativeTimeLabel, '5 phút trước');
});

test('Recent updates & Xem tất cả: includes Mới tasks (createdAt only), completed tasks, and rejects invalid/future timestamps', () => {
  const newCreatedOnly = makeTask({
    id: 'new_only',
    displayCode: '12',
    createdAt: '2026-12-25T02:50:00.000Z', // 10m ago, no updatedAt
    updatedAt: null,
  });
  const completedRecent = makeTask({
    id: 'done_recent',
    displayCode: '10.1',
    status: 'Hoàn thành',
    updatedAt: '2026-12-25T02:55:00.000Z', // 5m ago
  });
  const futureTimestamp = makeTask({
    id: 'future_ts',
    displayCode: '13',
    updatedAt: '2026-12-25T05:00:00.000Z', // future (+2h)
  });
  const invalidTimestamp = makeTask({
    id: 'invalid_ts',
    displayCode: '14',
    createdAt: 'not-a-date',
    updatedAt: 'invalid',
  });
  const stale49h = makeTask({
    id: 'stale_49h',
    displayCode: '15',
    updatedAt: '2026-12-23T02:00:00.000Z', // 49h ago
  });

  const allRecent = getRecentActivityTasks(
    [newCreatedOnly, completedRecent, futureTimestamp, invalidTimestamp, stale49h],
    REF_NOW
  );

  assert.deepEqual(
    allRecent.map((i) => i.task.id),
    ['done_recent', 'new_only']
  );
  // Completed task uses "Vừa cập nhật" (never fabricates "Vừa hoàn thành")
  assert.equal(allRecent[0].freshnessLabel, 'Vừa cập nhật');
  // Newly created task is preserved in "Xem tất cả" (not dropped by UI.2's updated-only filter)
  assert.equal(allRecent[1].freshnessLabel, 'Mới');
  assert.equal(isTaskInRecentActivity(newCreatedOnly, REF_NOW), true);
  assert.equal(isTaskInRecentActivity(completedRecent, REF_NOW), true);
  assert.equal(isTaskInRecentActivity(futureTimestamp, REF_NOW), false);
  assert.equal(isTaskInRecentActivity(invalidTimestamp, REF_NOW), false);
  assert.equal(isTaskInRecentActivity(stale49h, REF_NOW), false);
});

test('Recent updates resolves child parent context strictly via actual parentId (and marks orphan safely)', () => {
  const parent10 = makeTask({
    id: 'p10',
    displayCode: '10',
    parentId: null,
    title: 'Thiết kế & Phát triển App',
  });
  const child = makeTask({
    id: 'c10_1',
    displayCode: '99.1', // intentionally mismatched displayCode to verify parentId lookup
    parentId: 'p10',
    title: 'Nâng cấp thông báo âm lịch',
    updatedAt: '2026-12-25T02:55:00.000Z',
  });
  const orphan = makeTask({
    id: 'c_orphan',
    displayCode: '7.1',
    parentId: 'missing_parent',
    title: 'Việc con thiếu cha',
    updatedAt: '2026-12-25T02:50:00.000Z',
  });

  const recent = getRecentActivityTasks([parent10, child, orphan], REF_NOW);
  assert.equal(recent[0].task.id, 'c10_1');
  assert.equal(recent[0].parent?.id, 'p10');
  assert.equal(recent[0].parent?.title, 'Thiết kế & Phát triển App');
  assert.equal(recent[0].isOrphanChild, false);

  assert.equal(recent[1].task.id, 'c_orphan');
  assert.equal(recent[1].parent, null);
  assert.equal(recent[1].isOrphanChild, true);
});

test('hasAnyValidCreatedAt returns false when dataset lacks createdAt or only has invalid/future createdAt, and true when valid', () => {
  assert.equal(
    hasAnyValidCreatedAt(
      [
        makeTask({ id: 'a', createdAt: null, updatedAt: '2026-12-25T02:00:00.000Z' }),
        makeTask({ id: 'b', createdAt: 'bad-date' }),
        makeTask({ id: 'c', createdAt: '2026-12-26T00:00:00.000Z' }), // future
      ],
      REF_NOW
    ),
    false
  );
  assert.equal(
    hasAnyValidCreatedAt(
      [
        makeTask({ id: 'a', createdAt: null }),
        makeTask({ id: 'd', createdAt: '2026-12-20T00:00:00.000Z' }),
      ],
      REF_NOW
    ),
    true
  );
});

test('Natural code sorting orders 1, 2, 3, 3.2, 3.10, 4, 10, 100 naturally without mutating displayCode', () => {
  const unsorted = ['100', '10', '2', '3.10', '1', '3.2', '4', '3'].map(
    (code, idx) =>
      makeTask({
        id: `t_${code}`,
        displayCode: code,
        sortOrder: 99 - idx,
      })
  );

  const sorted = [...unsorted].sort(compareTasksByNaturalCode);
  assert.deepEqual(
    sorted.map((t) => t.displayCode),
    ['1', '2', '3', '3.2', '3.10', '4', '10', '100']
  );
});

test('Group recency sorting derives recency from matching child tasks and ignores context-only parent timestamps', () => {
  const parent1 = makeTask({
    id: 'p1',
    displayCode: '1',
    parentId: null,
    updatedAt: '2026-12-25T02:59:00.000Z', // very recent parent, BUT context-only (does not match filter!)
  });
  const child1_1 = makeTask({
    id: 'c1_1',
    displayCode: '1.1',
    parentId: 'p1',
    updatedAt: '2026-12-25T00:00:00.000Z', // 3h ago (matches)
  });

  const parent10 = makeTask({
    id: 'p10',
    displayCode: '10',
    parentId: null,
    updatedAt: '2026-12-01T00:00:00.000Z', // old parent
  });
  const child10_2 = makeTask({
    id: 'c10_2',
    displayCode: '10.2',
    parentId: 'p10',
    updatedAt: '2026-12-25T02:55:00.000Z', // 5m ago (matches) -> brings group 10 to the top!
  });

  const tree = buildFilteredTaskTree({
    parentTasks: [parent1, parent10],
    childrenByParent: {
      p1: [child1_1],
      p10: [child10_2],
    },
    hasActiveFilter: true,
    hasChildRestrictingFilter: true,
    // Suppose filter only matches the two children (so both parents are context-only)
    matchesTask: (t) => t.id === 'c1_1' || t.id === 'c10_2',
  });

  // Contextual parents must NOT be counted
  assert.equal(tree.matchedTaskCount, 2);

  const sortedGroups = sortFilteredTaskGroups({
    groups: tree.groups,
    sortMode: 'recent',
    referenceDate: REF_NOW,
  });

  // Group 10 MUST rank ahead of Group 1 because context-only parent1's 02:59 timestamp is ignored!
  assert.deepEqual(
    sortedGroups.map((g) => g.parent.displayCode),
    ['10', '1']
  );
});

test('Priority sorting obeys 7-tier order, ignores Mới/Vừa cập nhật, and excludes context-only parents from group priority', () => {
  const tOverdue = makeTask({ id: 't1', displayCode: '7', dueDate: '2026-12-20' });
  const tToday = makeTask({ id: 't2', displayCode: '6', dueDate: '2026-12-25' });
  const tDueSoon = makeTask({ id: 't3', displayCode: '5', dueDate: '2026-12-27' });
  const tPending = makeTask({
    id: 't4',
    displayCode: '4',
    status: 'Chờ duyệt',
    dueDate: '2027-01-15',
  });
  const tMissingNext = makeTask({
    id: 't5',
    displayCode: '3',
    status: 'Đang làm',
    nextStep: '',
    dueDate: '2027-01-15',
  });
  const tNormalFresh = makeTask({
    id: 't6',
    displayCode: '2',
    status: 'Đang làm',
    nextStep: 'Bình thường',
    dueDate: '2027-01-15',
    createdAt: '2026-12-25T02:55:00.000Z', // Mới -> MUST NOT elevate priority!
  });
  const tCompleted = makeTask({
    id: 't7',
    displayCode: '1',
    status: 'Hoàn thành',
    dueDate: '2026-12-01',
    updatedAt: '2026-12-25T02:58:00.000Z', // Vừa cập nhật -> still tier 7!
  });

  const sorted = [
    tCompleted,
    tNormalFresh,
    tMissingNext,
    tPending,
    tDueSoon,
    tToday,
    tOverdue,
  ].sort((a, b) => compareTasksByPriority(a, b, REF_NOW));

  assert.deepEqual(
    sorted.map((t) => getTaskPriorityTier(t, REF_NOW)),
    [1, 2, 3, 4, 5, 6, 7]
  );

  // Group priority: context-only overdue parent MUST NOT pull group ahead of genuinely overdue child group
  const overdueContextParent = makeTask({
    id: 'p_ctx',
    displayCode: '1',
    parentId: null,
    dueDate: '2026-12-10', // overdue, but NOT matched
  });
  const normalMatchedChild = makeTask({
    id: 'c_norm',
    displayCode: '1.1',
    parentId: 'p_ctx',
    dueDate: '2027-02-01',
    nextStep: 'Ổn định',
  });
  const healthyParent = makeTask({
    id: 'p_ok',
    displayCode: '2',
    parentId: null,
    dueDate: '2027-02-01',
  });
  const dueSoonMatchedChild = makeTask({
    id: 'c_soon',
    displayCode: '2.1',
    parentId: 'p_ok',
    dueDate: '2026-12-26', // tier 3
  });

  const tree = buildFilteredTaskTree({
    parentTasks: [overdueContextParent, healthyParent],
    childrenByParent: {
      p_ctx: [normalMatchedChild],
      p_ok: [dueSoonMatchedChild],
    },
    hasActiveFilter: true,
    hasChildRestrictingFilter: true,
    matchesTask: (t) => t.id === 'c_norm' || t.id === 'c_soon',
  });

  const sortedGroups = sortFilteredTaskGroups({
    groups: tree.groups,
    sortMode: 'priority',
    referenceDate: REF_NOW,
  });

  assert.deepEqual(
    sortedGroups.map((g) => g.parent.displayCode),
    ['2', '1']
  );

  // Flat list excludes context-only parents and never duplicates
  const flat = buildSortedFlatTaskList({
    groups: sortedGroups,
    sortMode: 'priority',
    referenceDate: REF_NOW,
  });
  assert.deepEqual(
    flat.map((t) => t.id),
    ['c_soon', 'c_norm']
  );
});

test('Vietnamese diacritic normalization & orphan child preservation work cleanly', () => {
  assert.equal(
    normalizeVietnameseSearchText('Đề cương Tổng thể — Quy chuẩn'),
    'de cuong tong the — quy chuan'
  );

  const orphan = makeTask({
    id: 'orphan_1',
    displayCode: '8.1',
    parentId: 'deleted_parent',
    title: 'Việc con không có cha',
  });
  const tree = buildFilteredTaskTree({
    parentTasks: [],
    childrenByParent: {},
    orphanChildren: [orphan],
    hasActiveFilter: false,
    hasChildRestrictingFilter: false,
    matchesTask: () => true,
  });
  assert.equal(tree.groups.length, 1);
  assert.equal(tree.groups[0].isOrphanChildGroup, true);
  assert.equal(tree.matchedTaskCount, 1);
});

test('summarizeChildGroupSignals computes attentionCount and latest child recency accurately', () => {
  const children = [
    makeTask({
      id: 'c1',
      parentId: 'p1',
      dueDate: '2026-12-22', // overdue + attention
      updatedAt: '2026-12-25T02:50:00.000Z', // 10m ago
    }),
    makeTask({
      id: 'c2',
      parentId: 'p1',
      status: 'Đang làm',
      nextStep: '', // missing next step -> attention
      dueDate: '2027-01-10',
      updatedAt: '2026-12-25T01:00:00.000Z', // 2h ago
    }),
    makeTask({
      id: 'c3',
      parentId: 'p1',
      status: 'Hoàn thành',
      dueDate: '2026-12-15',
      updatedAt: '2026-12-24T00:00:00.000Z',
    }),
  ];

  const summary = summarizeChildGroupSignals(children, REF_NOW);
  assert.equal(summary.overdueCount, 1);
  assert.equal(summary.attentionCount, 2);
  assert.equal(summary.latestActivityRelativeTime, '10 phút trước');
});
