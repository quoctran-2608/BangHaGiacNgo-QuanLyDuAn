import assert from 'node:assert/strict';
import test from 'node:test';
import type { TaskItem } from '../types/project.js';
import { getTaskDataReviewSummary } from './taskHelpers.js';
import {
  buildFilteredTaskTree,
  computeAttentionBreakdown,
  computeTaskQuickFilterCounts,
  evaluateTaskDeadline,
  evaluateTaskSignals,
  hasAnyValidDueDate,
  isTaskMissingNextStep,
  isTaskNew,
  isTaskRecentlyUpdated,
  matchesTaskQuickFilter,
  summarizeChildGroupSignals,
} from './taskSignals.js';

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
const REF_VN_MORNING = new Date('2026-12-25T03:00:00.000Z');

test('Mới: true when createdAt is valid and within 48h, false beyond 48h, never falls back to updatedAt', () => {
  const newTask = makeTask({
    createdAt: '2026-12-24T03:00:00.000Z', // 24h ago
    updatedAt: '2026-12-25T02:00:00.000Z', // 1h ago
  });
  const boundary48h = makeTask({
    createdAt: '2026-12-23T03:00:00.000Z', // exactly 48h ago
  });
  const oldTask = makeTask({
    createdAt: '2026-12-23T02:59:59.000Z', // 48h + 1s ago
  });
  const missingCreatedRecentUpdated = makeTask({
    createdAt: null,
    updatedAt: '2026-12-25T02:30:00.000Z', // 30m ago
  });

  assert.equal(isTaskNew(newTask, REF_VN_MORNING), true);
  assert.equal(isTaskNew(boundary48h, REF_VN_MORNING), true);
  assert.equal(isTaskNew(oldTask, REF_VN_MORNING), false);
  // Strictly never uses updatedAt as fallback for createdAt
  assert.equal(isTaskNew(missingCreatedRecentUpdated, REF_VN_MORNING), false);
});

test('Vừa cập nhật: valid updatedAt within 48h when NOT Mới; mutually exclusive with Mới; allowed on completed tasks', () => {
  const bothRecent = makeTask({
    createdAt: '2026-12-24T12:00:00.000Z',
    updatedAt: '2026-12-25T02:00:00.000Z',
  });
  const sigBoth = evaluateTaskSignals(bothRecent, REF_VN_MORNING);
  assert.equal(sigBoth.isNew, true);
  assert.equal(sigBoth.isRecentlyUpdated, false);
  assert.equal(sigBoth.freshnessLabel, 'Mới');

  const updatedOnly = makeTask({
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-25T01:00:00.000Z',
  });
  const sigUpdated = evaluateTaskSignals(updatedOnly, REF_VN_MORNING);
  assert.equal(sigUpdated.isNew, false);
  assert.equal(sigUpdated.isRecentlyUpdated, true);
  assert.equal(sigUpdated.freshnessLabel, 'Vừa cập nhật');

  // Completed task CAN still show Vừa cập nhật (never claims "Vừa hoàn thành")
  const completedRecentlyUpdated = makeTask({
    status: 'Hoàn thành',
    createdAt: null,
    updatedAt: '2026-12-25T02:00:00.000Z',
    dueDate: '2026-12-20',
  });
  const sigCompleted = evaluateTaskSignals(
    completedRecentlyUpdated,
    REF_VN_MORNING
  );
  assert.equal(sigCompleted.isRecentlyUpdated, true);
  assert.equal(sigCompleted.freshnessLabel, 'Vừa cập nhật');
  assert.equal(sigCompleted.isOverdue, false);
  assert.equal(sigCompleted.isDueSoon, false);
});

test('Timestamps: missing, invalid, or future timestamps are never classified as Mới or Vừa cập nhật', () => {
  const cases = [
    makeTask({ createdAt: null, updatedAt: null }),
    makeTask({ createdAt: '', updatedAt: '   ' }),
    makeTask({ createdAt: 'not-a-date', updatedAt: 'invalid-ts' }),
    makeTask({
      createdAt: '2026-12-25T04:00:00.000Z', // 1h in the future
      updatedAt: '2026-12-25T05:00:00.000Z', // 2h in the future
    }),
  ];

  for (const task of cases) {
    assert.equal(isTaskNew(task, REF_VN_MORNING), false);
    assert.equal(isTaskRecentlyUpdated(task, REF_VN_MORNING), false);
    const sig = evaluateTaskSignals(task, REF_VN_MORNING);
    assert.equal(sig.freshnessKind, null);
    assert.equal(sig.freshnessLabel, null);
  }
});

test('Deadline: Asia/Ho_Chi_Minh timezone boundary (UTC date vs VN date)', () => {
  // 2026-12-25T16:30:00.000Z = 2026-12-25 23:30 VN -> due 2026-12-25 is TODAY (not overdue)
  const vnLateNight25 = new Date('2026-12-25T16:30:00.000Z');
  // 2026-12-25T17:30:00.000Z = 2026-12-26 00:30 VN -> due 2026-12-25 is OVERDUE by 1 day
  const vnEarlyMorning26 = new Date('2026-12-25T17:30:00.000Z');

  const taskDue25 = makeTask({ dueDate: '2026-12-25', status: 'Đang làm' });

  const dLate25 = evaluateTaskDeadline(taskDue25, vnLateNight25);
  assert.equal(dLate25.kind, 'due_soon');
  assert.equal(dLate25.daysDiff, 0);
  assert.equal(dLate25.label, 'Đến hạn hôm nay');

  const dEarly26 = evaluateTaskDeadline(taskDue25, vnEarlyMorning26);
  assert.equal(dEarly26.kind, 'overdue');
  assert.equal(dEarly26.daysDiff, -1);
  assert.equal(dEarly26.overdueDays, 1);
  assert.equal(dEarly26.label, 'Quá hạn 1 ngày');
});

test('Deadline: Quá hạn, Đến hạn hôm nay, Còn 1-3 ngày, >3 ngày, and missing/invalid dueDate', () => {
  const overdue3 = evaluateTaskDeadline(
    makeTask({ dueDate: '2026-12-22' }),
    REF_VN_MORNING
  );
  assert.equal(overdue3.kind, 'overdue');
  assert.equal(overdue3.overdueDays, 3);
  assert.equal(overdue3.label, 'Quá hạn 3 ngày');

  const dueToday = evaluateTaskDeadline(
    makeTask({ dueDate: '2026-12-25' }),
    REF_VN_MORNING
  );
  assert.equal(dueToday.kind, 'due_soon');
  assert.equal(dueToday.label, 'Đến hạn hôm nay');

  const plus1 = evaluateTaskDeadline(
    makeTask({ dueDate: '2026-12-26' }),
    REF_VN_MORNING
  );
  assert.equal(plus1.kind, 'due_soon');
  assert.equal(plus1.label, 'Còn 1 ngày');

  const plus2 = evaluateTaskDeadline(
    makeTask({ dueDate: '2026-12-27' }),
    REF_VN_MORNING
  );
  assert.equal(plus2.kind, 'due_soon');
  assert.equal(plus2.label, 'Còn 2 ngày');

  const plus3 = evaluateTaskDeadline(
    makeTask({ dueDate: '2026-12-28' }),
    REF_VN_MORNING
  );
  assert.equal(plus3.kind, 'due_soon');
  assert.equal(plus3.label, 'Còn 3 ngày');

  const plus4 = evaluateTaskDeadline(
    makeTask({ dueDate: '2026-12-29' }),
    REF_VN_MORNING
  );
  assert.equal(plus4.kind, 'later');
  assert.equal(plus4.label, null);

  const missingDue = evaluateTaskDeadline(
    makeTask({ dueDate: null }),
    REF_VN_MORNING
  );
  assert.equal(missingDue.kind, 'none');

  const impossibleDate = evaluateTaskDeadline(
    makeTask({ dueDate: '2026-02-30' }),
    REF_VN_MORNING
  );
  assert.equal(impossibleDate.kind, 'none');
});

test('Completed and archived tasks are never overdue, due soon, or missing next step', () => {
  const completedTask = makeTask({
    status: 'Hoàn thành',
    dueDate: '2026-12-01',
    nextStep: null,
  });
  const sigDone = evaluateTaskSignals(completedTask, REF_VN_MORNING);
  assert.equal(sigDone.isOverdue, false);
  assert.equal(sigDone.isDueSoon, false);
  assert.equal(sigDone.isMissingNextStep, false);
  assert.equal(sigDone.needsAttention, false);

  const archivedTask = makeTask({
    status: 'Đang làm',
    dueDate: '2026-12-01',
    nextStep: '',
    reviewFlags: ['missing_hyperlink_url'],
    archivedAt: '2026-12-20T00:00:00.000Z',
  });
  const sigArchived = evaluateTaskSignals(archivedTask, REF_VN_MORNING);
  assert.equal(sigArchived.isOverdue, false);
  assert.equal(sigArchived.isDueSoon, false);
  assert.equal(sigArchived.isMissingNextStep, false);
  assert.equal(sigArchived.needsAttention, false);
});

test('Thiếu bước tiếp theo applies strictly to active Đang làm tasks with empty/whitespace nextStep', () => {
  assert.equal(
    isTaskMissingNextStep(makeTask({ status: 'Đang làm', nextStep: null })),
    true
  );
  assert.equal(
    isTaskMissingNextStep(makeTask({ status: 'Đang làm', nextStep: '   ' })),
    true
  );
  assert.equal(
    isTaskMissingNextStep(
      makeTask({ status: 'Đang làm', nextStep: 'Gửi bản nháp' })
    ),
    false
  );
  assert.equal(
    isTaskMissingNextStep(makeTask({ status: 'Hoàn thành', nextStep: null })),
    false
  );
  assert.equal(
    isTaskMissingNextStep(makeTask({ status: 'Tạm dừng', nextStep: null })),
    false
  );
  assert.equal(
    isTaskMissingNextStep(
      makeTask({ status: 'Chưa bắt đầu', nextStep: null })
    ),
    false
  );
  assert.equal(
    isTaskMissingNextStep(makeTask({ status: 'Chờ duyệt', nextStep: null })),
    false
  );
});

test('Cần chú ý aggregates warnings without double-counting, excludes pure Mới/Vừa cập nhật, and stays distinct from Cần rà soát', () => {
  const multiWarningTask = makeTask({
    id: 'multi',
    status: 'Đang làm',
    dueDate: '2026-12-20', // overdue
    nextStep: '', // missing next step
    reviewFlags: ['missing_hyperlink_url'], // data review
  });
  const dueSoonOnlyTask = makeTask({
    id: 'due_soon',
    status: 'Chưa bắt đầu',
    dueDate: '2026-12-27',
    nextStep: null,
  });
  const pendingApprovalTask = makeTask({
    id: 'pending',
    status: 'Chờ duyệt',
    dueDate: '2027-01-10',
    nextStep: 'Chờ trưởng nhóm duyệt',
  });
  const pureNewOnTrackTask = makeTask({
    id: 'pure_new',
    status: 'Đang làm',
    dueDate: '2027-01-15',
    nextStep: 'Chuẩn bị đề cương',
    createdAt: '2026-12-25T01:00:00.000Z',
  });
  const pureUpdatedOnTrackTask = makeTask({
    id: 'pure_updated',
    status: 'Đang làm',
    dueDate: '2027-01-15',
    nextStep: 'Đã bổ sung tài liệu',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-25T02:00:00.000Z',
  });

  // Pure Mới and Vừa cập nhật do NOT automatically mean Cần chú ý
  assert.equal(
    evaluateTaskSignals(pureNewOnTrackTask, REF_VN_MORNING).needsAttention,
    false
  );
  assert.equal(
    evaluateTaskSignals(pureUpdatedOnTrackTask, REF_VN_MORNING).needsAttention,
    false
  );

  // Distinction between Cần chú ý and Cần rà soát:
  // dueSoonOnlyTask needs attention, but has NO data review issue
  assert.equal(
    evaluateTaskSignals(dueSoonOnlyTask, REF_VN_MORNING).needsAttention,
    true
  );
  assert.equal(getTaskDataReviewSummary(dueSoonOnlyTask).hasAnyIssue, false);

  const counts = computeTaskQuickFilterCounts(
    [
      multiWarningTask,
      multiWarningTask, // duplicate entry must be deduplicated
      dueSoonOnlyTask,
      pendingApprovalTask,
      pureNewOnTrackTask,
      pureUpdatedOnTrackTask,
    ],
    REF_VN_MORNING
  );

  assert.deepEqual(counts, {
    all: 5,
    overdue: 1,
    due_soon: 1,
    new: 1,
    updated: 1,
    // multiWarningTask counts ONCE + dueSoonOnlyTask + pendingApprovalTask = 3
    attention: 3,
  });
});

test('buildFilteredTaskTree preserves parent context via actual parentId and excludes context-only parent from matchedTaskCount', () => {
  const parentHealthy = makeTask({
    id: 'parent_a',
    displayCode: '9', // intentionally different prefix to ensure parentId is used, not displayCode
    parentId: null,
    status: 'Đang làm',
    dueDate: '2027-02-01',
    nextStep: 'Đang tiến hành bình thường',
  });
  const childOverdue = makeTask({
    id: 'child_a1',
    displayCode: '3.1', // does NOT start with "9." — proves parentId is authoritative
    parentId: 'parent_a',
    status: 'Đang làm',
    dueDate: '2026-12-20',
    nextStep: 'Hoàn thiện gấp',
  });
  const childHealthy = makeTask({
    id: 'child_a2',
    displayCode: '9.2',
    parentId: 'parent_a',
    status: 'Đang làm',
    dueDate: '2027-02-10',
    nextStep: 'Bình thường',
  });

  const result = buildFilteredTaskTree({
    parentTasks: [parentHealthy],
    childrenByParent: { parent_a: [childOverdue, childHealthy] },
    hasActiveFilter: true,
    hasChildRestrictingFilter: true,
    matchesTask: (t) => matchesTaskQuickFilter(t, 'overdue', REF_VN_MORNING),
  });

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].parent.id, 'parent_a');
  assert.equal(result.groups[0].parentMatches, false);
  assert.equal(result.groups[0].isContextOnlyParent, true);
  assert.equal(result.groups[0].autoExpand, true);
  assert.deepEqual(
    result.groups[0].children.map((c) => c.id),
    ['child_a1']
  );
  // Context-only parent MUST NOT be counted in matchedTaskCount
  assert.equal(result.matchedTaskCount, 1);
  assert.equal(result.visibleChildCount, 1);
});

test('summarizeChildGroupSignals summarizes real child counts in priority order without marking parent', () => {
  const children = [
    makeTask({ id: 'c1', parentId: 'p1', dueDate: '2026-12-20' }),
    makeTask({ id: 'c2', parentId: 'p1', dueDate: '2026-12-26' }),
    makeTask({
      id: 'c3',
      parentId: 'p1',
      dueDate: '2027-01-10',
      createdAt: '2026-12-25T00:00:00.000Z',
    }),
  ];

  const summary = summarizeChildGroupSignals(children, REF_VN_MORNING);
  assert.equal(summary.overdueCount, 1);
  assert.equal(summary.dueSoonCount, 1);
  assert.equal(summary.newCount, 1);
  assert.equal(summary.visibleSignals.length, 2);
  assert.equal(summary.visibleSignals[0].label, '1 con quá hạn');
  assert.equal(summary.visibleSignals[1].label, '1 con sắp hạn');
});

test('UI.6 hasAnyValidDueDate: false when empty/invalid/archived-only, true when >= 1 active task has valid ISO dueDate', () => {
  assert.equal(hasAnyValidDueDate([]), false);
  assert.equal(
    hasAnyValidDueDate([
      makeTask({ id: 'a', dueDate: null }),
      makeTask({ id: 'b', dueDate: '   ' }),
      makeTask({ id: 'c', dueDate: '2026-02-30' }), // impossible calendar date
      makeTask({
        id: 'd',
        dueDate: '2026-12-30',
        archivedAt: '2026-12-20T00:00:00.000Z', // archived excluded
      }),
    ]),
    false
  );
  assert.equal(
    hasAnyValidDueDate([
      makeTask({ id: 'a', dueDate: null }),
      makeTask({ id: 'e', dueDate: '2026-12-30', status: 'Hoàn thành' }),
    ]),
    true
  );
});

test('UI.6 computeAttentionBreakdown: deduplicates total while counting overlapping attention reasons accurately', () => {
  const multi = makeTask({
    id: 'multi',
    status: 'Đang làm',
    dueDate: '2026-12-20', // overdue
    nextStep: '', // missingNextStep
    reviewFlags: ['missing_hyperlink_url'], // dataReview
  });
  const pending = makeTask({
    id: 'pending',
    status: 'Chờ duyệt',
    dueDate: '2026-12-26', // dueSoon + pendingApproval
    nextStep: 'Chờ duyệt',
  });
  const completed = makeTask({
    id: 'done',
    status: 'Hoàn thành',
    dueDate: '2026-12-01',
    nextStep: null,
  });
  const archived = makeTask({
    id: 'arch',
    status: 'Chờ duyệt',
    dueDate: '2026-12-01',
    archivedAt: '2026-12-24T00:00:00.000Z',
  });

  const breakdown = computeAttentionBreakdown(
    [multi, multi, pending, completed, archived],
    REF_VN_MORNING
  );

  assert.deepEqual(breakdown, {
    total: 2,
    overdue: 1,
    dueSoon: 1,
    pendingApproval: 1,
    missingNextStep: 1,
    dataReview: 1,
  });
});

