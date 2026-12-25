import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TasksView } from './TasksView';
import type { CategoryItem, ProjectMember, TaskItem } from '../types/project';

const sampleMembers: ProjectMember[] = [
  {
    uid: 'mem_a',
    email: 'a@example.com',
    displayName: 'Thành viên A',
    sheetAlias: '',
    role: 'admin',
    canApprove: true,
    isActive: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
  {
    uid: 'mem_b',
    email: 'b@example.com',
    displayName: 'Thành viên B',
    sheetAlias: '',
    role: 'member',
    canApprove: false,
    isActive: true,
    createdAt: '2025-01-01T00:00:00.000Z',
  },
];

const sampleCategories: CategoryItem[] = [
  {
    id: 'cat_outline',
    name: 'Đề cương',
    sortOrder: 1,
    color: '#477FAE',
    isActive: true,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    createdBy: 'mem_a',
    updatedBy: 'mem_a',
  },
  {
    id: 'cat_research',
    name: 'Nghiên cứu',
    sortOrder: 2,
    color: '#C9A14B',
    isActive: true,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    createdBy: 'mem_a',
    updatedBy: 'mem_a',
  },
];

const sampleTasks: TaskItem[] = [
  {
    id: 'tbhgn_1',
    displayCode: '1',
    parentId: null,
    sortOrder: 1,
    title: 'Đề cương tổng thể tài liệu',
    categoryId: 'cat_outline',
    category: 'Đề cương',
    assignees: ['Thành viên B'],
    assigneeUids: ['mem_b'],
    status: 'Tạm dừng',
    nextStep: null,
    dueDate: null,
    updatedAt: null,
    updatedBy: null,
    version: 1,
    referenceLinks: [],
    resultLinks: [
      {
        id: 'res_1',
        label: 'Bản đề cương v1',
        url: 'https://docs.google.com/document/d/example1',
        type: 'result',
      },
    ],
    notes: null,
    reviewFlags: [],
    archivedAt: null,
    archivedBy: null,
    isTestRecord: false,
  },
  {
    id: 'tbhgn_3',
    displayCode: '3',
    parentId: null,
    sortOrder: 2,
    title: 'Xây dựng thư viện tư liệu',
    categoryId: 'cat_research',
    category: 'Nghiên cứu',
    assignees: ['Thành viên B'],
    assigneeUids: ['mem_b'],
    status: 'Đang làm',
    nextStep: 'Rà soát nguồn',
    dueDate: '2026-12-30',
    updatedAt: null,
    updatedBy: null,
    version: 2,
    referenceLinks: [
      {
        id: 'ref_1',
        label: 'Thư mục nguồn',
        url: 'https://drive.google.com/drive/folders/example',
        type: 'reference',
      },
    ],
    resultLinks: [
      {
        id: 'res_3',
        label: 'Danh mục nguồn tổng hợp',
        url: 'https://docs.google.com/spreadsheets/d/example3',
        type: 'result',
      },
    ],
    notes: null,
    reviewFlags: [],
    archivedAt: null,
    archivedBy: null,
    isTestRecord: false,
  },
  {
    id: 'tbhgn_3_1',
    displayCode: '3.1',
    parentId: 'tbhgn_3',
    sortOrder: 1,
    title: 'Danh mục tác giả',
    categoryId: 'cat_research',
    category: 'Nghiên cứu',
    assignees: ['Thành viên A'],
    assigneeUids: ['mem_a'],
    status: 'Hoàn thành',
    nextStep: 'Đối chiếu danh mục',
    dueDate: '2026-12-23',
    updatedAt: null,
    updatedBy: null,
    version: 1,
    referenceLinks: [],
    resultLinks: [],
    notes: null,
    reviewFlags: [],
    archivedAt: null,
    archivedBy: null,
    isTestRecord: false,
  },
  {
    id: 'tbhgn_3_2',
    displayCode: '3.2',
    parentId: 'tbhgn_3',
    sortOrder: 2,
    title: 'Danh mục sách tham khảo',
    categoryId: 'cat_outline',
    category: 'Đề cương',
    assignees: ['Thành viên A', 'Thành viên B'],
    assigneeUids: ['mem_a', 'mem_b'],
    status: 'Chờ duyệt',
    nextStep: 'Chờ duyệt bản nháp',
    dueDate: '2026-12-27',
    updatedAt: null,
    updatedBy: null,
    version: 1,
    referenceLinks: [],
    resultLinks: [
      {
        id: 'res_3_2',
        label: 'Bản nháp sách tham khảo',
        url: 'https://docs.google.com/document/d/example32',
        type: 'result',
      },
    ],
    notes: null,
    reviewFlags: ['missing_hyperlink_url'],
    archivedAt: null,
    archivedBy: null,
    isTestRecord: false,
  },
];

function renderTasksView(): string {
  return renderToStaticMarkup(
    React.createElement(TasksView, {
      tasks: sampleTasks,
      categories: sampleCategories,
      members: sampleMembers,
      currentUser: sampleMembers[0],
      onSelectTask: () => {},
      onOpenNewTask: () => {},
      onNavigateToDocuments: () => {},
    })
  );
}

test('UI.1 Visual Foundation: standardizes pure white surfaces and neutral borders for leaf parents, group parents, and children', () => {
  const html = renderTasksView();

  // Both leaf parent (tbhgn_1) and expanded group parent (tbhgn_3) use unified white surface cards
  assert.match(html, /id="task-group-tbhgn_1"[^>]*bg-white/);
  assert.match(html, /id="task-group-tbhgn_3"[^>]*bg-white/);

  // Expanded child region uses pure bg-white (no warm-tinted #FAF8F3 or #FAF9F6 surface mismatch)
  assert.match(html, /id="task-children-tbhgn_3"[^>]*bg-white/);
  assert.doesNotMatch(html, /bg-\[#FAF9F6\]/);
  assert.doesNotMatch(html, /bg-\[#FAF8F3\]/);

  // No category-colored top gradient stripe across cards
  assert.doesNotMatch(html, /linear-gradient\(90deg/);

  // Neutral border & consistent rounded-xl tokens
  assert.match(html, /border-task-border/);
  assert.match(html, /rounded-xl/);
});

test('UI.1 Parent-Child Hierarchy: renders chevron, tree connectors, indentation, progress summary, and independent Chi tiết button', () => {
  const html = renderTasksView();

  // Expanded parent exposes chevron controls and independent detail button
  assert.match(html, /aria-controls="task-children-tbhgn_3"/);
  assert.match(html, /aria-expanded="true"/);
  assert.match(
    html,
    /aria-label="Mở chi tiết công việc 3: Xây dựng thư viện tư liệu"/
  );
  assert.match(html, /Chi tiết/);

  // Compact subtask progress without altering parent business status (parent remains Đang làm with 1/2 done)
  assert.match(html, /1\/2/);
  assert.match(html, /việc con xong/);
  assert.match(html, /Đang làm/);

  // Tree connector rails & child indentation present inside expanded group
  assert.match(html, /left-\[33px\]/);
  assert.match(html, /sm:pl-\[44px\]/);
  assert.match(html, /Danh mục tác giả/);
  assert.match(html, /Danh mục sách tham khảo/);
});

test('UI.1 Information Hierarchy: preserves categories, links, review warning, search/filter bar, and desktop column headers cleanly', () => {
  const html = renderTasksView();

  // Desktop 5-column aligned header labels
  assert.match(html, /Công việc &amp; Hạng mục/);
  assert.match(html, /Trạng thái/);
  assert.match(html, /Phụ trách/);
  assert.match(html, /Bước tiếp theo/);
  assert.match(html, /Hạn xử lý/);

  // Quiet inline category text, reference/result links, and semantic ReviewBadge preserved
  assert.match(html, /title="Hạng mục: Đề cương"/);
  assert.match(html, /title="Hạng mục: Nghiên cứu"/);
  assert.match(html, /1 tham khảo/);
  assert.match(html, /1 kết quả/);
  assert.match(html, /Cần rà soát dữ liệu/);

  // Core existing controls intact
  assert.match(html, /Thêm đầu việc/);
  assert.match(html, /Tài liệu dự án/);
  assert.match(html, /Thu gọn việc con/);
  assert.match(html, /Xem việc đã lưu trữ/);
});

test('UI.2 Quick Filters & Smart Signals: renders all 6 quick filters in order with accurate counts and row signals', () => {
  // 2026-12-25 10:00 VN
  const refNow = new Date('2026-12-25T03:00:00.000Z');
  const ui2Tasks: TaskItem[] = [
    {
      ...sampleTasks[0],
      id: 'tbhgn_1',
      displayCode: '1',
      parentId: null,
      status: 'Đang làm',
      nextStep: null, // missing next step (Đang làm + empty nextStep)
      dueDate: '2026-12-25', // due today (Sắp đến hạn, NOT overdue)
      createdAt: '2026-12-25T00:00:00.000Z', // Mới (3h ago)
      updatedAt: '2026-12-25T02:00:00.000Z',
    },
    {
      ...sampleTasks[1],
      id: 'tbhgn_3',
      displayCode: '3',
      parentId: null,
      status: 'Đang làm',
      nextStep: 'Rà soát nguồn',
      dueDate: '2026-12-30', // later
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-24T12:00:00.000Z', // Vừa cập nhật
    },
    {
      ...sampleTasks[2],
      id: 'tbhgn_3_1',
      displayCode: '3.1',
      parentId: 'tbhgn_3',
      status: 'Hoàn thành',
      nextStep: null,
      dueDate: '2026-12-20', // completed -> NEVER overdue
      createdAt: null,
      updatedAt: '2026-12-25T02:30:00.000Z', // completed CAN show Vừa cập nhật
    },
    {
      ...sampleTasks[3],
      id: 'tbhgn_3_2',
      displayCode: '3.2',
      parentId: 'tbhgn_3',
      status: 'Đang làm',
      nextStep: 'Bổ sung tài liệu',
      dueDate: '2026-12-23', // Quá hạn 2 ngày
      createdAt: null,
      updatedAt: '2026-12-10T00:00:00.000Z',
      reviewFlags: [],
    },
  ];

  const html = renderToStaticMarkup(
    React.createElement(TasksView, {
      tasks: ui2Tasks,
      categories: sampleCategories,
      members: sampleMembers,
      currentUser: sampleMembers[0],
      referenceDate: refNow,
      onSelectTask: () => {},
      onOpenNewTask: () => {},
      onNavigateToDocuments: () => {},
    })
  );

  // 6 quick filters in exact order with real pre-filter counts
  const labels = [
    'Tất cả công việc: 4 công việc',
    'Quá hạn: 1 công việc',
    'Sắp đến hạn: 1 công việc',
    'Mới: 1 công việc',
    'Vừa cập nhật: 2 công việc',
    'Cần chú ý: 2 công việc',
  ];
  let lastIndex = -1;
  for (const label of labels) {
    const idx = html.indexOf(`aria-label="${label}"`);
    assert.ok(idx > lastIndex, `Expected quick filter "${label}" in order`);
    lastIndex = idx;
  }

  // Row signals rendered cleanly
  assert.match(html, /Đến hạn hôm nay/);
  assert.match(html, /Quá hạn 2 ngày/);
  assert.match(html, /Thiếu bước tiếp theo/);
  assert.match(html, />Mới</);
  assert.match(html, /Vừa cập nhật/);
});

test('UI.2 Contextual Parent-Child Filtering: keeps context-only parent header, expands matching child, and excludes parent from matched count', () => {
  const refNow = new Date('2026-12-25T03:00:00.000Z');
  const contextTasks: TaskItem[] = [
    {
      ...sampleTasks[1],
      id: 'tbhgn_9',
      displayCode: '9',
      parentId: null,
      status: 'Đang làm',
      nextStep: 'Tiến độ bình thường',
      dueDate: '2027-01-20',
      createdAt: null,
      updatedAt: null,
    },
    {
      ...sampleTasks[3],
      id: 'tbhgn_9_1',
      displayCode: '9.1',
      parentId: 'tbhgn_9',
      title: 'Hạng mục con quá hạn',
      status: 'Đang làm',
      nextStep: 'Xử lý ngay',
      dueDate: '2026-12-22', // Quá hạn 3 ngày
      createdAt: null,
      updatedAt: null,
      reviewFlags: [],
    },
    {
      ...sampleTasks[2],
      id: 'tbhgn_9_2',
      displayCode: '9.2',
      parentId: 'tbhgn_9',
      title: 'Hạng mục con đúng hạn',
      status: 'Đang làm',
      nextStep: 'Bình thường',
      dueDate: '2027-01-15',
      createdAt: null,
      updatedAt: null,
    },
  ];

  const html = renderToStaticMarkup(
    React.createElement(TasksView, {
      tasks: contextTasks,
      categories: sampleCategories,
      members: sampleMembers,
      currentUser: sampleMembers[0],
      referenceDate: refNow,
      initialQuickFilter: 'overdue',
      onSelectTask: () => {},
      onOpenNewTask: () => {},
      onNavigateToDocuments: () => {},
    })
  );

  // Parent is kept as context header and auto-expanded
  assert.match(html, /id="task-group-tbhgn_9"/);
  assert.match(html, /Nhóm cha · ngữ cảnh/);
  assert.match(html, /aria-expanded="true"/);

  // Only matching child is rendered, non-matching child is filtered out
  assert.match(html, /Hạng mục con quá hạn/);
  assert.match(html, /Quá hạn 3 ngày/);
  assert.doesNotMatch(html, /Hạng mục con đúng hạn/);

  // Matched count is strictly 1/3 (context-only parent is NOT counted!)
  assert.match(html, /Đang xem 1 trên 3 công việc/);
  assert.match(html, />1\/3</);
});

test('UI.3 createdAt graceful handling: hides Mới quick filter when no task has valid createdAt while keeping Vừa cập nhật active', () => {
  const refNow = new Date('2026-12-25T03:00:00.000Z');
  const noCreatedAtTasks: TaskItem[] = sampleTasks.map((t, idx) => ({
    ...t,
    createdAt: null,
    updatedAt: idx === 1 ? '2026-12-25T02:50:00.000Z' : null,
  }));

  const html = renderToStaticMarkup(
    React.createElement(TasksView, {
      tasks: noCreatedAtTasks,
      categories: sampleCategories,
      members: sampleMembers,
      currentUser: sampleMembers[0],
      referenceDate: refNow,
      onSelectTask: () => {},
      onOpenNewTask: () => {},
      onNavigateToDocuments: () => {},
    })
  );

  // "Mới" filter is hidden when dataset has zero valid createdAt
  assert.doesNotMatch(html, /aria-label="Mới:/);
  // "Vừa cập nhật" and the remaining 4 filters stay active
  assert.match(html, /aria-label="Tất cả công việc: 4 công việc"/);
  assert.match(html, /aria-label="Vừa cập nhật: 1 công việc"/);
  assert.match(html, /lg:grid-cols-5/);
});

test('UI.3 Recent Updates & Xem tất cả: renders top 3 updates with parent context, excludes "Vừa hoàn thành", and preserves Mới tasks in Xem tất cả', () => {
  const refNow = new Date('2026-12-25T03:00:00.000Z');
  const activityTasks: TaskItem[] = [
    {
      ...sampleTasks[0],
      id: 'tbhgn_10',
      displayCode: '10',
      parentId: null,
      title: 'Thiết kế & Phát triển App',
      status: 'Đang làm',
      createdAt: null,
      updatedAt: '2026-12-24T06:00:00.000Z', // 21h ago (4th -> outside top 3)
    },
    {
      ...sampleTasks[2],
      id: 'tbhgn_10_1',
      displayCode: '10.1',
      parentId: 'tbhgn_10',
      title: 'Nâng cấp thông báo âm lịch',
      status: 'Hoàn thành',
      createdAt: null,
      updatedAt: '2026-12-25T02:55:00.000Z', // 5m ago (1st)
    },
    {
      ...sampleTasks[3],
      id: 'tbhgn_10_2',
      displayCode: '10.2',
      parentId: 'tbhgn_10',
      title: 'Tạo đầu việc mới trong 48 giờ',
      status: 'Chưa bắt đầu',
      createdAt: '2026-12-25T02:40:00.000Z', // 20m ago (2nd, createdAt only -> Mới!)
      updatedAt: null,
      reviewFlags: [],
    },
    {
      ...sampleTasks[1],
      id: 'tbhgn_100',
      displayCode: '100',
      parentId: null,
      title: 'Việc mã 100 vừa cập nhật',
      status: 'Đang làm',
      createdAt: null,
      updatedAt: '2026-12-25T02:00:00.000Z', // 1h ago (3rd)
    },
  ];

  // Default view: Recent Updates panel shows max 3 items sorted by recency (10.1 -> 10.2 -> 100)
  const htmlDefault = renderToStaticMarkup(
    React.createElement(TasksView, {
      tasks: activityTasks,
      categories: sampleCategories,
      members: sampleMembers,
      currentUser: sampleMembers[0],
      referenceDate: refNow,
      onSelectTask: () => {},
      onOpenNewTask: () => {},
      onNavigateToDocuments: () => {},
    })
  );

  assert.match(htmlDefault, /Cập nhật mới nhất/);
  assert.match(htmlDefault, /4<\/strong> việc trong 48 giờ/);
  assert.match(htmlDefault, /Xem tất cả/);
  // Child shows parent context & completed task never says "Vừa hoàn thành"
  assert.match(htmlDefault, /Thuộc .*\[10\].*Thiết kế &amp; Phát triển App/);
  assert.match(htmlDefault, /5 phút trước/);
  assert.doesNotMatch(htmlDefault, /Vừa hoàn thành/);

  // Recent panel section renders strictly 3 summary rows (10.1, 10.2, 100); [10] appears only as parent context
  const panelSectionMatch = htmlDefault.match(
    /<section aria-label="Cập nhật mới nhất trong 48 giờ"[\s\S]*?<\/section>/
  );
  assert.ok(panelSectionMatch, 'Expected RecentUpdatesPanel section');
  const panelHtml = panelSectionMatch[0];
  const recentItemButtons = panelHtml.match(/<button type="button" class="w-full text-left /g) ?? [];
  assert.equal(recentItemButtons.length, 3);
  assert.match(panelHtml, /\[10\.1\]/);
  assert.match(panelHtml, /\[10\.2\]/);
  assert.match(panelHtml, /\[100\]/);
  assert.doesNotMatch(panelHtml, /border-\[#E2E7EC\][^>]*>\[10\]<\/span>/);

  // "Xem tất cả" mode includes Mới task (10.2) AND updated tasks
  const htmlAllRecent = renderToStaticMarkup(
    React.createElement(TasksView, {
      tasks: activityTasks,
      categories: sampleCategories,
      members: sampleMembers,
      currentUser: sampleMembers[0],
      referenceDate: refNow,
      initialRecentActivityOnly: true,
      onSelectTask: () => {},
      onOpenNewTask: () => {},
      onNavigateToDocuments: () => {},
    })
  );

  assert.match(htmlAllRecent, /Quay lại danh sách mặc định/);
  assert.match(htmlAllRecent, /Tạo đầu việc mới trong 48 giờ/);
  assert.match(htmlAllRecent, /Nâng cấp thông báo âm lịch/);
  assert.match(htmlAllRecent, /Đang xem 4 trên 4 công việc/);
});

test('UI.3 View Modes & Smart Collapsed Groups: Flat List keeps parent context; collapsed group shows child warnings and recency', () => {
  const refNow = new Date('2026-12-25T03:00:00.000Z');
  const groupTasks: TaskItem[] = [
    {
      ...sampleTasks[0],
      id: 'tbhgn_7',
      displayCode: '7',
      parentId: null,
      title: 'Nhóm thu gọn mặc định',
      status: 'Đang làm',
      nextStep: 'Theo dõi việc con',
      dueDate: '2027-01-20',
      createdAt: null,
      updatedAt: null,
    },
    {
      ...sampleTasks[3],
      id: 'tbhgn_7_1',
      displayCode: '7.1',
      parentId: 'tbhgn_7',
      title: 'Việc con quá hạn trong nhóm thu gọn',
      status: 'Đang làm',
      nextStep: 'Xử lý gấp',
      dueDate: '2026-12-22', // Quá hạn 3 ngày
      createdAt: null,
      updatedAt: '2026-12-25T02:50:00.000Z', // 10 phút trước
      reviewFlags: [],
    },
    {
      ...sampleTasks[2],
      id: 'tbhgn_7_2',
      displayCode: '7.2',
      parentId: 'tbhgn_7',
      title: 'Việc con đã xong',
      status: 'Hoàn thành',
      nextStep: null,
      dueDate: '2026-12-20',
      createdAt: null,
      updatedAt: null,
    },
  ];

  // Grouped view: tbhgn_7 is collapsed by default -> displays child overdue count & recency without zero badges
  const htmlGrouped = renderToStaticMarkup(
    React.createElement(TasksView, {
      tasks: groupTasks,
      categories: sampleCategories,
      members: sampleMembers,
      currentUser: sampleMembers[0],
      referenceDate: refNow,
      onSelectTask: () => {},
      onOpenNewTask: () => {},
      onNavigateToDocuments: () => {},
    })
  );

  assert.match(htmlGrouped, /Theo nhóm công việc/);
  assert.match(htmlGrouped, /Danh sách ưu tiên/);
  assert.match(htmlGrouped, /1 con quá hạn/);
  assert.match(htmlGrouped, /Cập nhật 10 phút trước/);
  assert.doesNotMatch(htmlGrouped, /0 con /);

  // Flat List mode: renders deduplicated rows with explicit parent context for child tasks
  const htmlFlat = renderToStaticMarkup(
    React.createElement(TasksView, {
      tasks: groupTasks,
      categories: sampleCategories,
      members: sampleMembers,
      currentUser: sampleMembers[0],
      referenceDate: refNow,
      initialViewMode: 'flat',
      initialSortMode: 'priority',
      onSelectTask: () => {},
      onOpenNewTask: () => {},
      onNavigateToDocuments: () => {},
    })
  );

  assert.match(htmlFlat, /aria-label="Danh sách công việc dạng phẳng"/);
  assert.match(htmlFlat, /Thuộc .*\[7\].*Nhóm thu gọn mặc định/);
  // Overdue child 7.1 appears BEFORE healthy parent 7 and completed child 7.2 in priority sort
  const idx71 = htmlFlat.indexOf('id="task-flat-tbhgn_7_1"');
  const idx7 = htmlFlat.indexOf('id="task-flat-tbhgn_7"');
  const idx72 = htmlFlat.indexOf('id="task-flat-tbhgn_7_2"');
  assert.ok(idx71 > 0 && idx7 > idx71 && idx72 > idx7);
});
