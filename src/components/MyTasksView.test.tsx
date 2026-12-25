import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MyTasksView } from './MyTasksView.js';
import type { CategoryItem, ProjectMember, TaskItem } from '../types/project.js';

const REF_NOW = new Date('2026-04-20T12:00:00Z');

const categories: CategoryItem[] = [
  {
    id: 'cat_1',
    name: 'Nghiên cứu',
    color: '#477FAE',
    sortOrder: 1,
    isActive: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdBy: 'uid_admin',
    updatedBy: 'uid_admin',
  },
  {
    id: 'cat_2',
    name: 'Kỹ thuật',
    color: '#2F8B7C',
    sortOrder: 2,
    isActive: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    createdBy: 'uid_admin',
    updatedBy: 'uid_admin',
  },
];

const memberA: ProjectMember = {
  uid: 'uid_a',
  email: 'a@example.com',
  displayName: 'Nguyễn Văn A',
  role: 'member',
  canApprove: false,
  isActive: true,
  sheetAlias: 'Nguyễn Văn A',
  createdAt: '2026-01-01T00:00:00Z',
};

const memberB: ProjectMember = {
  uid: 'uid_b',
  email: 'b@example.com',
  displayName: 'Trần Thị B',
  role: 'member',
  canApprove: false,
  isActive: true,
  sheetAlias: 'Trần Thị B',
  createdAt: '2026-01-01T00:00:00Z',
};

const viewerUser: ProjectMember = {
  uid: 'uid_v',
  email: 'viewer@example.com',
  displayName: 'Khách Xem',
  role: 'viewer',
  canApprove: false,
  isActive: true,
  sheetAlias: 'Khách Xem',
  createdAt: '2026-01-01T00:00:00Z',
};

const members: ProjectMember[] = [memberA, memberB, viewerUser];

function makeTask(overrides: Partial<TaskItem> = {}): TaskItem {
  return {
    id: overrides.id ?? 't_1',
    displayCode: overrides.displayCode ?? '1',
    parentId: overrides.parentId ?? null,
    sortOrder: overrides.sortOrder ?? 100,
    title: overrides.title ?? 'Đầu việc mẫu',
    categoryId: overrides.categoryId ?? 'cat_1',
    category: overrides.category ?? 'Nghiên cứu',
    status: overrides.status !== undefined ? overrides.status : 'Đang làm',
    assignees: overrides.assignees ?? ['Nguyễn Văn A'],
    assigneeUids: overrides.assigneeUids ?? ['uid_a'],
    approverUids: overrides.approverUids,
    dueDate: overrides.dueDate ?? null,
    nextStep:
      overrides.nextStep !== undefined ? overrides.nextStep : 'Rà soát tài liệu',
    notes: overrides.notes ?? '',
    referenceLinks: overrides.referenceLinks ?? [],
    resultLinks: overrides.resultLinks ?? [],
    reviewFlags: overrides.reviewFlags ?? [],
    version: overrides.version ?? 1,
    createdAt: overrides.createdAt,
    updatedAt: overrides.updatedAt ?? '2026-04-10T08:00:00Z',
    updatedBy: overrides.updatedBy ?? 'uid_a',
    archivedAt: overrides.archivedAt ?? null,
    archivedBy: overrides.archivedBy ?? null,
  };
}

const noopSelect = () => {};
const noopQuickUpdate = async () => ({ ok: true });

describe('UI.4 MyTasksView SSR — Action-First Layout, Grouping Cases & Preservation', () => {
  const sampleTasks: TaskItem[] = [
    // Case B: Parent (3) belongs to B, child (3.1) belongs to A (overdue + recently updated)
    makeTask({
      id: 'p3',
      displayCode: '3',
      title: 'Xây dựng thư viện tư liệu',
      assigneeUids: ['uid_b'],
      assignees: ['Trần Thị B'],
      updatedAt: '2026-04-20T11:50:00Z', // B's update must NOT appear in A's recent updates!
    }),
    makeTask({
      id: 'c31',
      parentId: 'p3',
      displayCode: '3.1',
      title: 'Danh mục tác giả',
      assigneeUids: ['uid_a'],
      dueDate: '2026-04-18', // Overdue 2 days
      updatedAt: '2026-04-20T10:00:00Z', // 2 hours ago
    }),
    makeTask({
      id: 'c32_other',
      parentId: 'p3',
      displayCode: '3.2',
      title: 'Việc của Trần Thị B trong nhóm 3',
      assigneeUids: ['uid_b'],
      assignees: ['Trần Thị B'],
      dueDate: '2026-04-10',
    }),

    // Case A: Parent (4) and child (4.1) BOTH assigned to A; child (4.2) belongs to B
    makeTask({
      id: 'p4',
      displayCode: '4',
      title: 'Thống nhất quy chuẩn trình bày',
      assigneeUids: ['uid_a', 'uid_b'],
      assignees: ['Nguyễn Văn A', 'Trần Thị B'],
      dueDate: '2026-04-22', // Due soon (2 days)
    }),
    makeTask({
      id: 'c41',
      parentId: 'p4',
      displayCode: '4.1',
      title: 'Quy cách trích dẫn nguồn',
      assigneeUids: ['uid_a'],
      status: 'Đang làm',
      nextStep: null, // Missing next step
      dueDate: '2026-04-20', // Due today
      updatedAt: '2026-04-20T09:00:00Z',
    }),
    makeTask({
      id: 'c42_other',
      parentId: 'p4',
      displayCode: '4.2',
      title: 'Mẫu trình bày của B',
      assigneeUids: ['uid_b'],
      assignees: ['Trần Thị B'],
      status: 'Hoàn thành',
    }),

    // Case C: Assigned parent ONLY (5), children belong to B
    makeTask({
      id: 'p5',
      displayCode: '5',
      title: 'Điều phối in ấn',
      assigneeUids: ['uid_a'],
      status: 'Đang làm',
      nextStep: 'Liên hệ nhà in',
    }),
    makeTask({
      id: 'c51_other',
      parentId: 'p5',
      displayCode: '5.1',
      title: 'Việc con chỉ của B trong nhóm 5',
      assigneeUids: ['uid_b'],
      assignees: ['Trần Thị B'],
      status: 'Hoàn thành',
    }),

    // Case E: Orphan child whose parent is missing
    makeTask({
      id: 'c_orphan',
      parentId: 'missing_parent',
      displayCode: '9.1',
      title: 'Công việc con không có cha',
      assigneeUids: ['uid_a'],
      status: 'Chưa bắt đầu',
    }),

    // Completed personal task (must NOT enter "Cần xử lý trước")
    makeTask({
      id: 't_done',
      displayCode: '6',
      title: 'Công việc đã hoàn tất',
      assigneeUids: ['uid_a'],
      status: 'Hoàn thành',
      dueDate: '2026-04-01',
    }),

    // Collective-only task (separate section, never counted in personal total)
    makeTask({
      id: 't_group',
      displayCode: '8',
      title: 'Họp định kỳ toàn nhóm',
      assignees: ['Nhóm'],
      assigneeUids: [],
    }),
  ];

  it('renders compact header, action-first priority & personal recent panels, hides Mới when no createdAt, and excludes contextual/collective counts', () => {
    const html = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: sampleTasks,
        categories,
        members,
        currentUser: memberA,
        onSelectTask: noopSelect,
        onNavigateToTasks: () => {},
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
      })
    );

    // Header shows official name and exact personal count = 6 (c31, p4, c41, p5, c_orphan, t_done)
    assert.match(html, /Việc của tôi/);
    assert.match(html, /Nguyễn Văn A/);
    assert.match(html, /Hiển thị[\s\S]*6\/6[\s\S]*việc của tôi/);
    assert.match(html, /Danh sách công việc/);

    // Quick filter "Mới" is hidden when no personal task has createdAt
    assert.match(html, /Tất cả việc của tôi/);
    assert.match(html, /Vừa cập nhật/);
    assert.doesNotMatch(html, />Mới<\/span>/);
    // Compact mobile collapsible filter trigger aligned with TasksView
    assert.match(html, /Mở bộ lọc việc của tôi/);

    // Action-first summary panels
    assert.match(html, /Cần xử lý trước/);
    assert.match(html, /Quá hạn 2 ngày/);
    assert.match(html, /Đến hạn hôm nay/);
    assert.match(html, /Còn 2 ngày/);

    assert.match(html, /Cập nhật liên quan đến tôi/);
    // Never uses misleading inferred labels
    assert.doesNotMatch(html, /Vừa được giao cho bạn/);
    assert.doesNotMatch(html, /Vừa hoàn thành/);
    assert.doesNotMatch(html, /Chưa đọc/);

    // Case B contextual parent shows positioning metadata, never other member's child
    assert.match(html, /Nhóm cha · chỉ để định vị/);
    assert.match(html, /1 việc của tôi/);
    assert.doesNotMatch(html, /Việc của Trần Thị B trong nhóm 3/);

    // Case C shows team progress cleanly without injecting other member's child
    assert.match(html, /Tiến độ nhóm: 1\/1 hoàn thành/);
    assert.doesNotMatch(html, /Việc con chỉ của B trong nhóm 5/);

    // Case E orphan child shows fallback parent notice
    assert.match(html, /Nhóm cha không khả dụng/);

    // Collective section preserved separately with count (1)
    assert.match(html, /Việc chung của nhóm/);
    assert.doesNotMatch(html, /Họp định kỳ toàn nhóm/); // Collapsed by default
  });

  it('shows Mới quick filter when at least one personal task has valid createdAt', () => {
    const tasksWithCreatedAt = [
      makeTask({
        id: 't_new',
        displayCode: '1',
        title: 'Việc mới tạo',
        assigneeUids: ['uid_a'],
        createdAt: '2026-04-20T10:00:00Z',
        updatedAt: '2026-04-20T10:00:00Z',
      }),
    ];

    const html = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: tasksWithCreatedAt,
        categories,
        members,
        currentUser: memberA,
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
      })
    );

    assert.match(html, />Mới<\/span>/);
  });

  it('never renders quick edit buttons on contextual parent headers (Case B)', () => {
    const onlyCaseB = [
      makeTask({
        id: 'p3',
        displayCode: '3',
        title: 'Cha ngữ cảnh',
        assigneeUids: ['uid_b'],
        assignees: ['Trần Thị B'],
      }),
      makeTask({
        id: 'c31',
        parentId: 'p3',
        displayCode: '3.1',
        title: 'Con của A',
        assigneeUids: ['uid_a'],
      }),
    ];

    const html = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: onlyCaseB,
        categories,
        members,
        currentUser: memberA,
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
      })
    );

    // Quick status trigger exists ONLY for 3.1, NEVER for contextual parent 3
    assert.match(html, /Đổi trạng thái công việc 3\.1/);
    assert.doesNotMatch(html, /Đổi trạng thái công việc 3:/);
  });

  it('renders Smart Collapsed Group summary strictly for personal children when groups are collapsed', () => {
    const html = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: sampleTasks,
        categories,
        members,
        currentUser: memberA,
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
        initialCollapsedGroups: true,
      })
    );

    // Collapsed summary displays personal child counts & overdue/recency signals
    assert.match(html, /1 việc con của tôi/);
    assert.match(html, /1 việc con quá hạn/);
    assert.match(html, /Cập nhật 2 giờ trước/);
    assert.match(html, /Mở rộng tất cả/);
  });

  it('renders Flat Priority List with parent context and zero contextual parent cards', () => {
    const html = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: sampleTasks,
        categories,
        members,
        currentUser: memberA,
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
        initialViewMode: 'flat',
      })
    );

    // Flat list includes unboxed parent context for child tasks
    assert.match(html, /Nhóm[\s\S]*3[\s\S]*Xây dựng thư viện tư liệu/);
    assert.match(html, /Nhóm[\s\S]*4[\s\S]*Thống nhất quy chuẩn trình bày/);
    // Does not render grouped contextual header label
    assert.doesNotMatch(html, /Nhóm cha · chỉ để định vị/);
  });

  it('preserves RBAC read-only view for viewers and expands collective tasks section cleanly', () => {
    const viewerTasks = [
      makeTask({
        id: 't_v',
        displayCode: '1',
        title: 'Việc gán cho viewer',
        assigneeUids: ['uid_v'],
        assignees: ['Khách Xem'],
      }),
      makeTask({
        id: 't_group',
        displayCode: '8',
        title: 'Họp định kỳ toàn nhóm',
        assignees: ['Nhóm'],
        assigneeUids: [],
      }),
    ];

    const html = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: viewerTasks,
        categories,
        members,
        currentUser: viewerUser,
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
        initialShowGroupTasks: true,
      })
    );

    assert.match(html, /Chỉ đọc/);
    assert.doesNotMatch(html, /Đổi trạng thái công việc/);
    assert.doesNotMatch(html, /Sửa bước/);
    assert.doesNotMatch(html, /Thêm bước/);
    assert.match(html, /Họp định kỳ toàn nhóm/);
    assert.match(html, /Việc nhóm chung/);
  });

  it('UI.6 counts Chờ duyệt strictly on direct personal tasks, shows conditional deadline note only when 0 valid dueDates, and shows attention breakdown', () => {
    const noDuePersonalTasks: TaskItem[] = [
      // Contextual parent owned by B with Chờ duyệt (MUST NOT count in A's Chờ duyệt!)
      makeTask({
        id: 'p_ctx',
        displayCode: '2',
        title: 'Cha ngữ cảnh chờ duyệt',
        status: 'Chờ duyệt',
        assigneeUids: ['uid_b'],
        assignees: ['Trần Thị B'],
        dueDate: '2026-04-15', // B's dueDate must NOT affect A's personal deadline note
      }),
      // Direct personal task for A in Chờ duyệt (no dueDate)
      makeTask({
        id: 'c_mine_pending',
        parentId: 'p_ctx',
        displayCode: '2.1',
        title: 'Việc của A đang chờ duyệt',
        status: 'Chờ duyệt',
        assigneeUids: ['uid_a'],
        dueDate: null,
        nextStep: null,
      }),
      // Collective task in Chờ duyệt (MUST NOT count in A's Chờ duyệt!)
      makeTask({
        id: 't_collective_pending',
        displayCode: '8',
        title: 'Việc chung chờ duyệt',
        status: 'Chờ duyệt',
        assignees: ['Nhóm'],
        assigneeUids: [],
        dueDate: null,
      }),
    ];

    const htmlNoDue = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: noDuePersonalTasks,
        categories,
        members,
        currentUser: memberA,
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
        initialQuickFilter: 'attention',
      })
    );

    assert.match(htmlNoDue, /aria-label="Chờ duyệt: 1 công việc"/);
    assert.match(htmlNoDue, /Chưa đặt hạn cho các công việc/);
    assert.match(htmlNoDue, /Gồm[\s\S]*?1[\s\S]*?việc cần chú ý:/);
    assert.match(htmlNoDue, /Chờ duyệt \([\s\S]*?1[\s\S]*?\)/);

    // When sampleTasks (which have valid personal dueDates) render, deadline note is hidden
    const htmlWithDue = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: sampleTasks,
        categories,
        members,
        currentUser: memberA,
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
      })
    );
    assert.doesNotMatch(htmlWithDue, /Chưa đặt hạn cho các công việc/);
  });

  it('UI.6 compact cards hide empty Bước tiếp theo and Chưa đặt hạn placeholders while preserving real nextStep on any status and Thêm bước action', () => {
    const compactTasks: TaskItem[] = [
      makeTask({
        id: 't_paused_empty',
        displayCode: '1',
        title: 'Việc tạm dừng không có bước tiếp theo',
        status: 'Tạm dừng',
        nextStep: null,
        dueDate: null,
      }),
      makeTask({
        id: 't_paused_with_step',
        displayCode: '2',
        title: 'Việc tạm dừng có bước tiếp theo thật',
        status: 'Tạm dừng',
        nextStep: 'Chờ xác nhận bản thảo trước khi tiếp tục',
        dueDate: null,
      }),
      makeTask({
        id: 't_inprogress_missing',
        displayCode: '3',
        title: 'Việc đang làm thiếu bước tiếp theo',
        status: 'Đang làm',
        nextStep: '   ',
        dueDate: null,
      }),
    ];

    const html = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: compactTasks,
        categories,
        members,
        currentUser: memberA,
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
      })
    );

    // No empty placeholder rows for nextStep or dueDate inside task cards
    const cardsStart = html.indexOf('<article id="my-task-');
    assert.ok(cardsStart > 0);
    const cardsHtml = html.slice(cardsStart);
    assert.doesNotMatch(
      cardsHtml,
      /Bước tiếp theo:<\/span>\s*<span[^>]*>—<\/span>/
    );
    assert.doesNotMatch(cardsHtml, /Chưa đặt hạn/);
    // Real nextStep on Tạm dừng is still displayed
    assert.match(cardsHtml, /Chờ xác nhận bản thảo trước khi tiếp tục/);
    // Đang làm with empty nextStep still warns
    assert.match(cardsHtml, /Thiếu bước tiếp theo/);
    // Permitted user still gets Thêm bước / Sửa bước actions
    assert.match(cardsHtml, /Thêm bước/);
    assert.match(cardsHtml, /Sửa bước/);
  });

  it('UI.6 renders synchronized pastel summary panels with mobile 1-item preview and deduplicates grouped child category', () => {
    const richTasks: TaskItem[] = [
      ...sampleTasks,
      // Add a 2nd child under p4 with DIFFERENT category (Kỹ thuật) vs c41 (Nghiên cứu = same as p4)
      makeTask({
        id: 'c43_diff_cat',
        parentId: 'p4',
        displayCode: '4.3',
        title: 'Việc con khác hạng mục',
        categoryId: 'cat_2',
        category: 'Kỹ thuật',
        assigneeUids: ['uid_a'],
        status: 'Đang làm',
        nextStep: 'Kiểm thử API',
        updatedAt: '2026-04-20T11:30:00Z',
      }),
    ];

    const html = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: richTasks,
        categories,
        members,
        currentUser: memberA,
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
      })
    );

    // Synchronized pastel headers on both panels
    const priorityMatch = html.match(
      /<section aria-label="Cần xử lý trước"[\s\S]*?<\/section>/
    );
    const recentMatch = html.match(
      /<section aria-label="Cập nhật liên quan đến tôi trong 48 giờ"[\s\S]*?<\/section>/
    );
    assert.ok(priorityMatch, 'Expected PriorityTasksPanel section');
    assert.ok(recentMatch, 'Expected RecentUpdatesPanel section');

    assert.match(priorityMatch[0], /bg-\[#FFF8E5\]/);
    assert.match(recentMatch[0], /bg-\[#EAF3FA\]/);
    // Both panels have >= 3 items -> rows 2 and 3 use hidden sm:flex for mobile 1-item default preview
    assert.equal(
      (priorityMatch[0].match(/<button[^>]*class="[^"]*hidden sm:flex/g) ?? [])
        .length,
      2
    );
    assert.equal(
      (recentMatch[0].match(/<button[^>]*class="[^"]*hidden sm:flex/g) ?? [])
        .length,
      2
    );

    // Inside grouped card p4 (Nghiên cứu):
    // c41 (Nghiên cứu) omits CategoryChip; c43_diff_cat (Kỹ thuật) keeps CategoryChip
    const c41Idx = html.indexOf('id="my-task-c41"');
    const c43Idx = html.indexOf('id="my-task-c43_diff_cat"');
    assert.ok(c41Idx > 0 && c43Idx > 0);
    const firstSlice =
      c41Idx < c43Idx
        ? html.slice(c41Idx, c43Idx)
        : html.slice(c41Idx, c41Idx + 1200);
    assert.doesNotMatch(firstSlice, /title="Hạng mục: Nghiên cứu"/);
    assert.match(
      html.slice(c43Idx, c43Idx + 1400),
      /title="Hạng mục: Kỹ thuật"/
    );
  });

  it('UI.6.1 aligns code & title without flex-wrap orphan lines, trims redundant PriorityTasksPanel StatusBadge, distinguishes all 3 child progress cases, and avoids duplicate freshness labels', () => {
    const ui61Tasks: TaskItem[] = [
      // All-mine parent (all 2 children belong to A -> "1/2 việc con của tôi hoàn thành")
      makeTask({
        id: 'p_all_mine',
        displayCode: '10',
        title:
          'Đầu việc cha có tiêu đề rất dài để kiểm tra căn chỉnh mã công việc trên cùng một khối',
        assigneeUids: ['uid_a'],
        status: 'Đang làm',
        nextStep: null, // Thiếu bước tiếp theo -> PriorityTasksPanel omits redundant "Đang làm" badge
        updatedAt: '2026-04-20T10:00:00Z', // 2 giờ trước -> "Cập nhật 2 giờ trước", never "Vừa cập nhật · ..."
      }),
      makeTask({
        id: 'c_all_1',
        parentId: 'p_all_mine',
        displayCode: '10.1',
        title: 'Việc con thứ nhất đã xong',
        assigneeUids: ['uid_a'],
        status: 'Hoàn thành',
        nextStep: null,
        resultLinks: [
          {
            id: 'r1',
            label: 'Tài liệu kết quả',
            url: 'https://docs.google.com/document/d/ui61',
            type: 'result',
          },
        ],
      }),
      makeTask({
        id: 'c_all_2',
        parentId: 'p_all_mine',
        displayCode: '10.2',
        title: 'Việc con thứ hai tạm dừng gọn nhẹ',
        assigneeUids: ['uid_a'],
        status: 'Tạm dừng',
        nextStep: null,
      }),
      // Partial-mine parent (1 of 2 children belongs to A)
      makeTask({
        id: 'p_partial',
        displayCode: '11',
        title: 'Nhóm chia sẻ với đồng đội',
        assigneeUids: ['uid_a'],
        status: 'Đang làm',
        nextStep: 'Phối hợp rà soát',
        dueDate: '2026-04-18', // Overdue -> PriorityTasksPanel KEEPS StatusBadge because overdue does not imply status
      }),
      makeTask({
        id: 'c_part_mine',
        parentId: 'p_partial',
        displayCode: '11.1',
        title: 'Việc con của A trong nhóm chia sẻ',
        assigneeUids: ['uid_a'],
        status: 'Chờ duyệt', // Chờ duyệt -> PriorityTasksPanel omits redundant "Chờ duyệt" badge
        nextStep: null,
      }),
      makeTask({
        id: 'c_part_other',
        parentId: 'p_partial',
        displayCode: '11.2',
        title: 'Việc con của B trong nhóm chia sẻ',
        assigneeUids: ['uid_b'],
        assignees: ['Trần Thị B'],
        status: 'Hoàn thành',
      }),
    ];

    const html = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: ui61Tasks,
        categories,
        members,
        currentUser: memberA,
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        referenceDate: REF_NOW,
      })
    );

    // 1. Code + title blocks never use flex-wrap (no orphan code on separate line)
    assert.doesNotMatch(html, /flex items-baseline gap-1\.5 (?:min-w-0 )?flex-wrap/);
    assert.match(html, /flex items-baseline gap-1\.5 sm:gap-2 min-w-0/);

    // 2. Concise freshness copy without "Vừa cập nhật · ..." duplication
    assert.match(html, /Cập nhật 2 giờ trước/);
    assert.doesNotMatch(html, /Vừa cập nhật ·/);

    // 3. Exact personal vs partial child progress distinction
    assert.match(html, /1\/2 việc con của tôi hoàn thành/);
    assert.match(
      html,
      /0\/1 việc con của tôi · Nhóm: 1\/2 hoàn thành/
    );

    // 4. PriorityTasksPanel hides redundant badges when implied by reason, keeps badge for overdue
    const priorityMatch = html.match(
      /<section aria-label="Cần xử lý trước"[\s\S]*?<\/section>/
    );
    assert.ok(priorityMatch, 'Expected PriorityTasksPanel section');
    const priorityHtml = priorityMatch[0];
    // Overdue task p_partial retains its StatusBadge ("Đang làm")
    const overdueRowMatch = priorityHtml.match(
      /Nhóm chia sẻ với đồng đội[\s\S]*?<\/button>/
    );
    assert.ok(overdueRowMatch);
    assert.match(overdueRowMatch[0], /title="Trạng thái: Đang làm"/);
    // Missing-next-step task p_all_mine omits redundant "Đang làm" badge
    const missingStepRowMatch = priorityHtml.match(
      /Đầu việc cha có tiêu đề rất dài[\s\S]*?<\/button>/
    );
    assert.ok(missingStepRowMatch);
    assert.doesNotMatch(missingStepRowMatch[0], /title="Trạng thái:/);
    // Pending-approval task c_part_mine omits redundant "Chờ duyệt" badge
    const pendingRowMatch = priorityHtml.match(
      /Việc con của A trong nhóm chia sẻ[\s\S]*?<\/button>/
    );
    assert.ok(pendingRowMatch);
    assert.doesNotMatch(pendingRowMatch[0], /title="Trạng thái:/);

    // 5. Compact task card (10.2 Tạm dừng, no nextStep) has NO dedicated border-t next-step row yet preserves all quick actions
    const cAll2Start = html.indexOf('id="my-task-c_all_2"');
    const cAll2End = html.indexOf('</article>', cAll2Start);
    assert.ok(cAll2Start > 0 && cAll2End > cAll2Start);
    const cAll2Html = html.slice(cAll2Start, cAll2End);
    assert.doesNotMatch(cAll2Html, /border-t border-\[#F1F4F8\]/);
    assert.match(cAll2Html, /Đổi trạng thái công việc 10\.2/);
    assert.match(cAll2Html, /Thêm bước/);
    assert.match(cAll2Html, /Chi tiết/);
  });

  it('UI.6.2 Mobile-first refinement: unclipped KPIs, collapsible attention summary with scope distinction, clean 1-row search+filter bar, vertical PriorityTasksPanel rows, and preserved RBAC quick actions', () => {
    const mobileTasks: TaskItem[] = [
      makeTask({
        id: 'p_mob',
        displayCode: '10',
        title: 'Đầu việc cha dài để kiểm tra giao diện Mobile Việc của tôi',
        assigneeUids: ['uid_a'],
        status: 'Đang làm',
        nextStep: null,
        updatedAt: '2026-04-20T10:30:00Z',
      }),
      makeTask({
        id: 'c_mob_1',
        parentId: 'p_mob',
        displayCode: '10.1',
        title: 'Việc con chờ duyệt để kiểm tra lọc phạm vi trên Mobile',
        assigneeUids: ['uid_a'],
        status: 'Chờ duyệt',
        nextStep: 'Chờ duyệt bản thảo',
        updatedAt: '2026-04-20T11:00:00Z',
      }),
    ];

    const html = renderToStaticMarkup(
      React.createElement(MyTasksView, {
        tasks: mobileTasks,
        categories,
        members,
        currentUser: memberA,
        initialQuickFilter: 'attention',
        initialStatusFilter: 'Đang làm',
        onSelectTask: noopSelect,
        onQuickUpdate: noopQuickUpdate,
        onNavigateToTasks: () => {},
        referenceDate: REF_NOW,
      })
    );

    // 1. KPI strip: short mobile labels without mobile truncate + hidden mobile icons
    assert.match(html, /<span class="sm:hidden">Sắp hạn<\/span>/);
    assert.match(html, /<span class="sm:hidden">Cập nhật<\/span>/);
    assert.match(html, /leading-tight sm:truncate/);
    assert.match(html, /hidden sm:block w-3\.5 h-3\.5/);

    // 2. Collapsible Mobile "Cần chú ý" summary with explicit scope distinction when narrowed
    assert.match(html, /aria-expanded="false"[^>]*>[\s\S]*?2 việc cần chú ý của tôi[\s\S]*?Lý do/);
    assert.match(html, /Đang xem 1\/2 việc theo bộ lọc/);

    // 3. PriorityTasksPanel & RecentUpdatesPanel use vertical Mobile stack + line-clamp-2 parent context
    const priorityMatch = html.match(
      /<section aria-label="Cần xử lý trước"[\s\S]*?<\/section>/
    );
    assert.ok(priorityMatch, 'Expected PriorityTasksPanel');
    assert.match(priorityMatch[0], /flex-col items-stretch gap-1\.5 sm:flex-row/);
    assert.match(priorityMatch[0], /line-clamp-2 sm:line-clamp-none sm:truncate/);

    // 4. Clean 1-row Mobile Search + Lọc toolbar without cramped truncated "Theo nhóm" outside panel
    assert.match(html, /placeholder="Tìm việc của tôi\.\.\."/);
    assert.match(html, /pb-\[calc\(1rem\+env\(safe-area-inset-bottom\)\)\] sm:pb-0/);

    // 5. All RBAC quick actions preserved on matched Mobile card without Mobile internal border-t divider
    assert.match(html, /sm:border-t sm:border-\[#F1F4F8\]/);
    assert.match(html, /Đổi trạng thái công việc 10/);
    assert.match(html, /Thêm bước/);
    assert.match(html, /Chi tiết/);
  });
});


