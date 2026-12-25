import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectMember, TaskItem } from '../types/project.js';
import {
  buildMyTasksGroupedTree,
  getMyPrioritySummaryTasks,
} from './myTasksHelpers.js';
import { partitionMyWorkTasks } from './taskHelpers.js';
import { getRecentActivityTasks } from './taskActivity.js';

function makeTask(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: overrides.id ?? 't_default',
    displayCode: overrides.displayCode ?? '1',
    parentId: overrides.parentId ?? null,
    sortOrder: overrides.sortOrder ?? 100,
    title: overrides.title ?? 'Công việc mẫu',
    categoryId: overrides.categoryId ?? 'cat_1',
    category: overrides.category ?? 'Nghiên cứu',
    status: overrides.status !== undefined ? overrides.status : 'Đang làm',
    assignees: overrides.assignees ?? ['Thành viên A'],
    assigneeUids: overrides.assigneeUids ?? ['uid_a'],
    approverUids: overrides.approverUids,
    dueDate: overrides.dueDate ?? null,
    nextStep:
      overrides.nextStep !== undefined ? overrides.nextStep : 'Tiếp tục xử lý',
    notes: overrides.notes ?? '',
    referenceLinks: overrides.referenceLinks ?? [],
    resultLinks: overrides.resultLinks ?? [],
    reviewFlags: overrides.reviewFlags ?? [],
    version: overrides.version ?? 1,
    createdAt: overrides.createdAt,
    updatedAt: overrides.updatedAt ?? '2026-04-01T08:00:00Z',
    updatedBy: overrides.updatedBy ?? 'uid_a',
    archivedAt: overrides.archivedAt ?? null,
    archivedBy: overrides.archivedBy ?? null,
  };
}

const memberA: ProjectMember = {
  uid: 'uid_a',
  email: 'a@example.com',
  displayName: 'Thành viên A',
  role: 'member',
  canApprove: false,
  isActive: true,
  sheetAlias: 'Thành viên A',
  createdAt: '2026-01-01T00:00:00Z',
};

const adminUser: ProjectMember = {
  uid: 'uid_admin',
  email: 'admin@example.com',
  displayName: 'Quản trị viên',
  role: 'admin',
  canApprove: true,
  isActive: true,
  sheetAlias: 'Quản trị',
  createdAt: '2026-01-01T00:00:00Z',
};

// Reference: 2026-04-20 12:00 UTC = 2026-04-20 19:00 Asia/Ho_Chi_Minh
const REF_NOW = new Date('2026-04-20T12:00:00Z');

describe('UI.4 My Tasks Helpers — Grouping Cases A-E & Assignment Semantics', () => {
  it('handles Cases A, B, C, D, E simultaneously with exact personal counts and zero duplicates', () => {
    // Case A: Assigned BOTH parent (4) and child (4.1), while 4.2 belongs to someone else
    const p4 = makeTask({
      id: 'p4',
      displayCode: '4',
      title: 'Thống nhất quy chuẩn',
      assigneeUids: ['uid_a', 'uid_b'], // Multi-assignee!
      assignees: ['Thành viên A', 'Thành viên B'],
      status: 'Đang làm',
    });
    const c41 = makeTask({
      id: 'c41',
      parentId: 'p4',
      displayCode: '4.1',
      title: 'Quy cách trích dẫn',
      assigneeUids: ['uid_a'],
      status: 'Đang làm',
    });
    const c42Other = makeTask({
      id: 'c42',
      parentId: 'p4',
      displayCode: '4.2',
      title: 'Việc của người khác',
      assigneeUids: ['uid_b'],
      assignees: ['Thành viên B'],
      status: 'Hoàn thành',
      dueDate: '2026-04-01', // Other person's overdue/done child must not appear in A's personal list
    });

    // Case B: Assigned child ONLY (3.1), parent (3) belongs to B and is overdue!
    const p3Other = makeTask({
      id: 'p3',
      displayCode: '3',
      title: 'Thư viện tư liệu',
      assigneeUids: ['uid_b'],
      assignees: ['Thành viên B'],
      dueDate: '2026-04-01', // Contextual parent is overdue, must NOT distort A's priority or counts!
      updatedAt: '2026-04-20T11:59:00Z', // Contextual parent very recent, must NOT distort A's recency!
    });
    const c31 = makeTask({
      id: 'c31',
      parentId: 'p3',
      displayCode: '3.1',
      title: 'Danh mục tác giả',
      assigneeUids: ['uid_a'],
      status: 'Đang làm',
      dueDate: '2026-05-10',
      updatedAt: '2026-04-10T08:00:00Z',
    });
    const c32Other = makeTask({
      id: 'c32',
      parentId: 'p3',
      displayCode: '3.2',
      title: 'Sách tham khảo của B',
      assigneeUids: ['uid_b'],
      status: 'Đang làm',
      dueDate: '2026-04-01',
    });

    // Case C: Assigned parent ONLY (5), children belong to B
    const p5 = makeTask({
      id: 'p5',
      displayCode: '5',
      title: 'Phụ trách nhóm 5',
      assigneeUids: ['uid_a'],
      status: 'Đang làm',
    });
    const c51Other = makeTask({
      id: 'c51',
      parentId: 'p5',
      displayCode: '5.1',
      title: 'Con của B trong nhóm 5',
      assigneeUids: ['uid_b'],
      status: 'Hoàn thành',
    });
    const c52Other = makeTask({
      id: 'c52',
      parentId: 'p5',
      displayCode: '5.2',
      title: 'Con khác của B trong nhóm 5',
      assigneeUids: ['uid_b'],
      status: 'Đang làm',
    });

    // Case D: Standalone personal task (6)
    const p6Standalone = makeTask({
      id: 'p6',
      displayCode: '6',
      title: 'Việc độc lập',
      assigneeUids: ['uid_a'],
      status: 'Chưa bắt đầu',
    });

    // Case E: Orphan personal child whose parentId is missing/archived
    const cOrphan = makeTask({
      id: 'c_orphan',
      parentId: 'missing_parent_99',
      displayCode: '99.1',
      title: 'Việc con mồ côi',
      assigneeUids: ['uid_a'],
      status: 'Đang làm',
    });

    // Collective task assigned to BOTH Nhóm and uid_a -> must be directTask ONLY (not collectiveOnly)
    const collectiveAndA = makeTask({
      id: 't_both',
      displayCode: '7',
      title: 'Việc nhóm có gán A',
      assignees: ['Nhóm', 'Thành viên A'],
      assigneeUids: ['uid_a'],
    });

    // Collective-only task -> must NOT enter directTasks or grouped personal tree
    const collectiveOnly = makeTask({
      id: 't_group_only',
      displayCode: '8',
      title: 'Việc nhóm chung chưa gán A',
      assignees: ['Nhóm'],
      assigneeUids: [],
    });

    const allTasks = [
      p4,
      c41,
      c42Other,
      p3Other,
      c31,
      c32Other,
      p5,
      c51Other,
      c52Other,
      p6Standalone,
      cOrphan,
      collectiveAndA,
      collectiveOnly,
    ];

    const { activeTasks, directTasks, collectiveOnlyTasks } =
      partitionMyWorkTasks(allTasks, 'uid_a');

    // Personal tasks: p4, c41, c31, p5, p6Standalone, cOrphan, collectiveAndA = 7
    assert.equal(directTasks.length, 7);
    assert.deepEqual(
      collectiveOnlyTasks.map((t) => t.id),
      ['t_group_only']
    );

    const tree = buildMyTasksGroupedTree({
      activeTasks,
      directTasks,
      hasActiveFilter: false,
      matchesTask: () => true,
      sortMode: 'code',
      referenceDate: REF_NOW,
    });

    // Total matched personal tasks MUST equal directTasks.length (7), NEVER counting p3Other!
    assert.equal(tree.matchedTaskCount, 7);

    // Flat list must have strictly 7 unique personal tasks and MUST NOT include contextual p3Other
    assert.equal(tree.flatTasks.length, 7);
    assert.ok(!tree.flatTasks.some((t) => t.id === 'p3'));
    assert.equal(new Set(tree.flatTasks.map((t) => t.id)).size, 7);

    // Case B verification (p3)
    const group3 = tree.groups.find((g) => g.parent.id === 'p3')!;
    assert.ok(group3);
    assert.equal(group3.parentIsAssigned, false);
    assert.equal(group3.isContextOnlyParent, true);
    assert.deepEqual(
      group3.children.map((c) => c.id),
      ['c31']
    );
    // Smart child summary for group3 must ONLY evaluate c31 (not c32Other which is overdue!)
    assert.equal(group3.myChildSignals.overdueCount, 0);

    // Case A verification (p4)
    const group4 = tree.groups.find((g) => g.parent.id === 'p4')!;
    assert.ok(group4);
    assert.equal(group4.parentIsAssigned, true);
    assert.equal(group4.isContextOnlyParent, false);
    assert.deepEqual(
      group4.children.map((c) => c.id),
      ['c41']
    );
    assert.equal(group4.totalMyChildrenCount, 1);
    assert.equal(group4.totalGroupChildrenCount, 2);
    assert.equal(group4.totalGroupCompletedChildrenCount, 1);

    // Case C verification (p5): other members' children MUST NOT be added to group5.children
    const group5 = tree.groups.find((g) => g.parent.id === 'p5')!;
    assert.ok(group5);
    assert.equal(group5.parentIsAssigned, true);
    assert.equal(group5.children.length, 0);
    assert.equal(group5.totalMyChildrenCount, 0);
    assert.equal(group5.totalGroupChildrenCount, 2);
    assert.equal(group5.totalGroupCompletedChildrenCount, 1);

    // Case D verification (p6)
    const group6 = tree.groups.find((g) => g.parent.id === 'p6')!;
    assert.ok(group6);
    assert.equal(group6.children.length, 0);
    assert.equal(group6.totalGroupChildrenCount, 0);

    // Case E verification (orphan)
    const groupOrphan = tree.groups.find((g) => g.parent.id === 'c_orphan')!;
    assert.ok(groupOrphan);
    assert.equal(groupOrphan.isOrphanChildGroup, true);
    assert.equal(groupOrphan.parentIsAssigned, true);
  });

  it('prevents contextual parent overdue/recent status from distorting group priority or recency sort', () => {
    // Contextual parent p1 is overdue + updated 1 minute ago, but user's child c11 is neither overdue nor recent
    const p1Context = makeTask({
      id: 'p1',
      displayCode: '1',
      assigneeUids: ['uid_b'],
      dueDate: '2026-04-01',
      updatedAt: '2026-04-20T11:59:00Z',
    });
    const c11 = makeTask({
      id: 'c11',
      parentId: 'p1',
      displayCode: '1.1',
      assigneeUids: ['uid_a'],
      dueDate: '2026-05-15',
      updatedAt: '2026-04-10T08:00:00Z',
    });

    // Personal task p2 is due soon (in 2 days) and updated 2 hours ago
    const p2Personal = makeTask({
      id: 'p2',
      displayCode: '2',
      assigneeUids: ['uid_a'],
      dueDate: '2026-04-22',
      updatedAt: '2026-04-20T10:00:00Z',
    });

    const activeTasks = [p1Context, c11, p2Personal];
    const directTasks = [c11, p2Personal];

    const byPriority = buildMyTasksGroupedTree({
      activeTasks,
      directTasks,
      hasActiveFilter: false,
      matchesTask: () => true,
      sortMode: 'priority',
      referenceDate: REF_NOW,
    });
    assert.deepEqual(
      byPriority.groups.map((g) => g.parent.id),
      ['p2', 'p1']
    );

    const byRecent = buildMyTasksGroupedTree({
      activeTasks,
      directTasks,
      hasActiveFilter: false,
      matchesTask: () => true,
      sortMode: 'recent',
      referenceDate: REF_NOW,
    });
    assert.deepEqual(
      byRecent.groups.map((g) => g.parent.id),
      ['p2', 'p1']
    );
  });
});

describe('UI.4 Priority Summary ("Cần xử lý trước") & Personal Recent Updates', () => {
  it('orders urgent tasks strictly by priority tier, keeps old overdue tasks on top, and excludes completed/fresh-only tasks', () => {
    const parent3 = makeTask({
      id: 'p3',
      displayCode: '3',
      title: 'Nhóm tư liệu',
      assigneeUids: ['uid_b'],
    });

    // Old overdue task with stale updatedAt (must still be #1!)
    const tOldOverdue = makeTask({
      id: 't_old_overdue',
      parentId: 'p3',
      displayCode: '3.1',
      title: 'Quá hạn cũ',
      assigneeUids: ['uid_a'],
      dueDate: '2026-04-10',
      updatedAt: '2026-03-01T08:00:00Z',
    });

    // Due today
    const tDueToday = makeTask({
      id: 't_today',
      displayCode: '4',
      title: 'Đến hạn hôm nay',
      assigneeUids: ['uid_a'],
      dueDate: '2026-04-20',
      updatedAt: '2026-04-19T08:00:00Z',
    });

    // Due soon (2 days)
    const tDueSoon = makeTask({
      id: 't_soon',
      displayCode: '5',
      title: 'Sắp đến hạn',
      assigneeUids: ['uid_a'],
      dueDate: '2026-04-22',
      updatedAt: '2026-04-19T08:00:00Z',
    });

    // Pending approval
    const tPending = makeTask({
      id: 't_pending',
      displayCode: '6',
      title: 'Đang chờ duyệt',
      assigneeUids: ['uid_a'],
      status: 'Chờ duyệt',
      nextStep: 'Chờ duyệt bản thảo',
    });

    // Missing next step
    const tMissingStep = makeTask({
      id: 't_missing',
      displayCode: '7',
      title: 'Thiếu bước tiếp theo',
      assigneeUids: ['uid_a'],
      status: 'Đang làm',
      nextStep: null,
    });

    // Purely fresh/recently updated task with NO attention signals -> MUST NOT enter priority summary!
    const tPureRecent = makeTask({
      id: 't_recent_only',
      displayCode: '8',
      title: 'Việc vừa cập nhật bình thường',
      assigneeUids: ['uid_a'],
      status: 'Đang làm',
      nextStep: 'Đang viết nháp',
      createdAt: '2026-04-20T11:00:00Z',
      updatedAt: '2026-04-20T11:30:00Z',
      dueDate: '2026-05-20',
    });

    // Completed task with past dueDate -> MUST NOT enter priority summary!
    const tDone = makeTask({
      id: 't_done',
      displayCode: '9',
      title: 'Việc đã xong',
      assigneeUids: ['uid_a'],
      status: 'Hoàn thành',
      dueDate: '2026-04-01',
      updatedAt: '2026-04-20T11:45:00Z',
    });

    const activeTasks = [
      parent3,
      tOldOverdue,
      tDueToday,
      tDueSoon,
      tPending,
      tMissingStep,
      tPureRecent,
      tDone,
    ];
    const directTasks = activeTasks.filter((t) =>
      t.assigneeUids.includes('uid_a')
    );

    const summary = getMyPrioritySummaryTasks({
      directTasks,
      activeTasks,
      currentUser: memberA,
      referenceDate: REF_NOW,
      limit: 3,
    });

    assert.equal(summary.totalAttentionCount, 5);
    assert.deepEqual(
      summary.items.map((i) => i.task.id),
      ['t_old_overdue', 't_today', 't_soon']
    );
    assert.equal(summary.items[0].primaryReasonLabel, 'Quá hạn 10 ngày');
    assert.equal(summary.items[0].parent?.id, 'p3');
    assert.equal(summary.items[1].primaryReasonLabel, 'Đến hạn hôm nay');
    assert.equal(summary.items[2].primaryReasonLabel, 'Còn 2 ngày');

    // When admin views pending approval task, reason reflects "Cần bạn duyệt"
    const adminPending = getMyPrioritySummaryTasks({
      directTasks: [tPending],
      activeTasks: [tPending],
      currentUser: adminUser,
      referenceDate: REF_NOW,
      limit: 3,
    });
    assert.equal(adminPending.items[0].primaryReasonLabel, 'Cần bạn duyệt');
    assert.equal(adminPending.items[0].pendingApprovalAction, true);

    // Non-approver member sees "Chờ duyệt"
    const memberPending = getMyPrioritySummaryTasks({
      directTasks: [tPending],
      activeTasks: [tPending],
      currentUser: memberA,
      referenceDate: REF_NOW,
      limit: 3,
    });
    assert.equal(memberPending.items[0].primaryReasonLabel, 'Chờ duyệt');
    assert.equal(memberPending.items[0].pendingApprovalAction, false);
  });

  it('scopes personal recent updates strictly to directTasks while resolving external parent context from activeTasks', () => {
    const externalParent = makeTask({
      id: 'p10',
      displayCode: '10',
      title: 'Nhóm thiết kế',
      assigneeUids: ['uid_b'],
      updatedAt: '2026-04-20T11:55:00Z', // Other person's update -> must NOT appear in A's recent updates!
    });
    const myChildRecent = makeTask({
      id: 'c101',
      parentId: 'p10',
      displayCode: '10.1',
      title: 'Cập nhật giao diện',
      assigneeUids: ['uid_a'],
      updatedAt: '2026-04-20T10:00:00Z',
    });
    const myTaskOld = makeTask({
      id: 't_old',
      displayCode: '11',
      title: 'Việc cũ hơn 48 giờ',
      assigneeUids: ['uid_a'],
      updatedAt: '2026-04-15T10:00:00Z',
    });

    const activeTasks = [externalParent, myChildRecent, myTaskOld];
    const directTasks = [myChildRecent, myTaskOld];

    const recent = getRecentActivityTasks(directTasks, REF_NOW, {
      limit: 3,
      parentPool: activeTasks,
    });

    assert.equal(recent.length, 1);
    assert.equal(recent[0].task.id, 'c101');
    assert.equal(recent[0].parent?.id, 'p10');
    assert.equal(recent[0].parent?.title, 'Nhóm thiết kế');
    assert.equal(recent[0].freshnessLabel, 'Vừa cập nhật');
  });
});
