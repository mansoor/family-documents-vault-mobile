import { CATEGORY_KEYS, CATEGORY_LABELS, type CabinetLayout, type DocumentTypeView, type FolderDivider } from '@fdv/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { Scale, Stethoscope } from 'lucide-react-native';
import DocumentsScreen from '../app/(tabs)/documents';
import { KindChooser } from '../capture/choose';
import { withChosen } from '../capture/types';
import { dividerTopic, stepTopic, topicOfCabinet, topicOfDrawer, topicOfFolder } from '../cabinet/model';
import { DocumentDetail } from '../documents/detail';
import { listQuery, NO_FILTERS, oneEach, searchQuery } from '../documents/filter-model';
import { detailRows, type DetailsSheet } from '../print/document-print';
import { audit } from '../test-support/a11y';
import { libraryDoc, openSearch, unlocked } from '../test-support/lookup';
import { installed } from '../test-support/render';
import { resetRoutes } from '../test-support/router';
import { capabilities, testVault, type TestVault } from '../test-support/vault';
import { categoryIconOf, kindPickOptions } from '../ui/category-icon';

jest.mock(
  'expo-router',
  () => jest.requireActual<typeof import('../test-support/router')>('../test-support/router').routerMock,
);

const ORIGIN = 'https://vault.test';

beforeEach(() => {
  installed();
  resetRoutes();
});

/** The list's queries as this screen asked them (not the panel's counts, of one row). */
const asked = (t: TestVault) =>
  t.calls
    .filter((c) => c.startsWith(`GET ${ORIGIN}/api/v1/documents?`))
    .map((c) => new URL(c.slice(4)).searchParams)
    .filter((q) => q.get('sort') !== null && q.get('limit') !== '1');

/** A vault with the Documents table, several of each where `several`, and a sort by category where `byCategory`. */
function vault(opts: { several?: boolean; byCategory?: boolean } = {}): TestVault {
  const t = testVault([ORIGIN]);
  t.caps = capabilities({
    server_version: '0.9.0',
    features: {
      ...capabilities().features,
      document_table: true,
      ...(opts.several !== false ? { document_filters: true } : {}),
      ...(opts.byCategory ? { category_sort: true } : {}),
    },
  });
  t.vault.state.documents.push(
    { id: 'p1', title: 'Passport', type_key: 'passport', owner_member_id: 'fake-member', tags: [], extra: {} } as never,
    { id: 'w1', title: 'Will', type_key: 'will', owner_member_id: 'fake-member', tags: [], extra: {} } as never,
  );
  return t;
}

describe('categories in sight: what each vault is asked (app 0.29.0)', () => {
  it('several categories comma-separated where the vault takes several; one on an older vault', () => {
    const f = { ...NO_FILTERS, categories: ['identity', 'legal'] };
    expect(listQuery(f, { sort: 'title', table: true, several: true })).toEqual(
      expect.objectContaining({ category: 'identity,legal' }),
    );
    expect(listQuery(f, { sort: 'recent', table: false, several: false })).toEqual({ sort: 'recent', category: 'identity' });
    expect(listQuery(NO_FILTERS, { sort: 'recent', table: true, several: true })).toEqual({ sort: 'recent' });
  });

  it('the search: every category on a vault with V1; on an older one the category chosen before the kind’s', () => {
    const f = { ...NO_FILTERS, kinds: ['passport'], categories: ['legal', 'tax'] };
    expect(searchQuery(f, { several: true, categoryOf: () => 'identity' })).toEqual(
      expect.objectContaining({ category: 'legal,tax', type_key: 'passport' }),
    );
    expect(searchQuery(f, { several: false, categoryOf: () => 'identity' })).toEqual({ category: 'legal' });
    expect(searchQuery({ ...f, categories: [] }, { several: false, categoryOf: () => 'identity' })).toEqual({
      category: 'identity',
    });
  });

  it('by category, a column sort; never asked of a vault without the table', () => {
    expect(listQuery(NO_FILTERS, { sort: 'category', table: true, several: true })).toEqual({
      sort: 'category',
      direction: 'asc',
    });
    expect(listQuery(NO_FILTERS, { sort: 'category', table: false, several: false })).toEqual({ sort: 'recent' });
  });
});

describe('the Category filter (app 0.29.0)', () => {
  it('the twelve in their own order, each with its icon; several chosen, asked, and a chip that says them', async () => {
    const t = vault();
    await unlocked(t, <DocumentsScreen />);
    await waitFor(() => expect(screen.getAllByTestId(/^doc-row-/)).toHaveLength(2));
    await openSearch();
    await fireEvent.press(await screen.findByTestId('documents-filters'));
    await fireEvent.press(await screen.findByTestId('filter-category-identity'));
    await fireEvent.press(screen.getByTestId('filter-categories-more'));
    const picker = await screen.findByTestId('filter-categories');
    // Every one of the twelve, Identity first and Other last, as the vault orders them.
    const picks = within(picker).getAllByTestId(/^filter-categories-pick-/);
    expect(picks.map((p) => p.props.testID.replace('filter-categories-pick-', ''))).toEqual([...CATEGORY_KEYS]);
    expect(within(picker).getByTestId('filter-categories-pick-medical')).toHaveTextContent('Medical');
    expect(audit()).toEqual([]);
    await fireEvent.press(within(picker).getByTestId('filter-categories-pick-legal'));
    await fireEvent.press(screen.getByTestId('filter-categories-done'));
    await fireEvent.press(screen.getByTestId('filters-apply'));

    await waitFor(() => expect(asked(t).at(-1)?.get('category')).toBe('identity,legal'));
    expect(screen.getByTestId('documents-chip-categories')).toHaveTextContent(/^Identity/);
    expect(screen.getByTestId('documents-filters').props.accessibilityLabel).toBe('Filters: 1 on');
    expect(audit()).toEqual([]);
    await fireEvent.press(screen.getByTestId('documents-chip-categories'));
    await waitFor(() => expect(asked(t).at(-1)?.get('category')).toBeNull());
  });

  it('an older vault: one category, a choice replacing the one before', async () => {
    const t = vault({ several: false });
    await unlocked(t, <DocumentsScreen />);
    await openSearch();
    await fireEvent.press(await screen.findByTestId('documents-filters'));
    await fireEvent.press(await screen.findByTestId('filter-category-identity'));
    await fireEvent.press(screen.getByTestId('filter-category-legal'));
    await fireEvent.press(screen.getByTestId('filters-apply'));
    await waitFor(() => expect(asked(t).at(-1)?.get('category')).toBe('legal'));
  });
});

describe('the sort by category (app 0.29.0)', () => {
  it('offered where the vault sorts by it, and asked as a column sort', async () => {
    const t = vault({ byCategory: true });
    await unlocked(t, <DocumentsScreen />);
    await fireEvent.press(await screen.findByTestId('documents-sort'));
    await fireEvent.press(await screen.findByTestId('documents-sort-category'));
    await waitFor(() => expect(asked(t).at(-1)?.get('sort')).toBe('category'));
    expect(asked(t).at(-1)?.get('direction')).toBe('asc');
    expect(screen.getByTestId('documents-sort')).toHaveTextContent('Category, A to Z');
  });

  it('not offered by a vault without it', async () => {
    const t = vault();
    await unlocked(t, <DocumentsScreen />);
    await fireEvent.press(await screen.findByTestId('documents-sort'));
    await screen.findByTestId('documents-sort-title');
    expect(screen.queryByTestId('documents-sort-category')).toBeNull();
  });
});

describe('kinds under their categories (app 0.29.0)', () => {
  it('in the categories’ order, A to Z within each; a household’s own under theirs; none given under Other', () => {
    const options = kindPickOptions([
      { key: 'payslip', label: 'Payslip', category: 'work' },
      { key: 'will', label: 'Will', category: 'legal' },
      { key: 'passport', label: 'Passport', category: 'identity' },
      { key: 'driving', label: 'Driving licence', category: 'identity' },
      { key: 'our_lease', label: 'Our lease', category: 'property' },
      { key: 'loose', label: 'Loose', category: null },
      { key: 'odd', label: 'Odd', category: 'hobbies' },
      { key: 'gym', label: 'Gym', category: 'other' },
    ]);
    expect(options.map((o) => [o.value, o.group])).toEqual([
      ['driving', 'Identity'],
      ['passport', 'Identity'],
      ['will', 'Legal'],
      ['our_lease', 'Property & vehicle'],
      ['payslip', 'Work'],
      ['gym', 'Other'],
      ['loose', 'Other'],
      ['odd', 'hobbies'],
    ]);
    // Each heading's icon; none for a category this app has never heard of.
    expect(options[2]?.groupIcon).toBe(Scale);
    expect(options.at(-1)?.groupIcon).toBeUndefined();
  });

  it('an icon for each of the twelve, none for no category or an unknown one', () => {
    expect(categoryIconOf('medical')).toBe(Stethoscope);
    for (const c of CATEGORY_KEYS) expect(categoryIconOf(c)).toBeTruthy();
    expect(categoryIconOf(null)).toBeNull();
    expect(categoryIconOf('hobbies')).toBeNull();
    expect(categoryIconOf('constructor')).toBeNull();
  });

  it('the filters’ kinds picker, under headings in the categories’ order', async () => {
    const t = vault();
    await unlocked(t, <DocumentsScreen />);
    await openSearch();
    await fireEvent.press(await screen.findByTestId('documents-filters'));
    await fireEvent.press(await screen.findByTestId('filter-kinds-more'));
    const picker = await screen.findByTestId('filter-kinds');
    const heads = within(picker)
      .getAllByRole('header')
      .map((h) => String(h.props.children))
      // The sheet's own title is a header too: the groups' are in capitals.
      .filter((h) => h !== 'Kind');
    const named = CATEGORY_KEYS.map((c) => (CATEGORY_LABELS[c] ?? c).toUpperCase());
    expect(heads.length).toBeGreaterThan(1);
    expect(heads[0]).toBe('IDENTITY');
    // Each a category's own heading, in the categories' order.
    const order = heads.map((h) => named.indexOf(h));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});

describe('a kind hidden or archived since it was chosen (app 0.29.0)', () => {
  const kind = (key: string, label: string, category: string, hidden = false) =>
    ({ key, label, category, hidden }) as DocumentTypeView;
  const TYPES = [
    kind('passport', 'Passport', 'identity'),
    kind('drivers_licence', 'Driving licence', 'identity'),
    kind('bank_statement', 'Bank statement', 'financial'),
    kind('utility_bill', 'Utility bill', 'bills'),
    kind('old_lease', 'Old lease', 'property', true),
    kind('note', 'Note', 'other'),
  ];

  it('stays in the list where it is chosen, never a note’s, and nowhere else', () => {
    const shown = TYPES.slice(0, 1);
    expect(withChosen(shown, TYPES, ['old_lease']).map((t) => t.key)).toEqual(['passport', 'old_lease']);
    expect(withChosen(shown, TYPES, [null]).map((t) => t.key)).toEqual(['passport']);
    expect(withChosen(shown, TYPES, ['note']).map((t) => t.key)).toEqual(['passport']);
    expect(withChosen(shown, TYPES, ['passport']).map((t) => t.key)).toEqual(['passport']);
  });

  it('in the ⋯ sheet of the kind chooser, under its own category, chosen', async () => {
    const t = testVault([ORIGIN]);
    await unlocked(
      t,
      <KindChooser
        types={TYPES}
        chosen="old_lease"
        onChoose={() => undefined}
        label="What it is"
        ids={{ more: 'kinds-more', find: 'kinds-find', picker: 'kinds' }}
      />,
    );
    await fireEvent.press(await screen.findByTestId('kinds-more'));
    const old = await screen.findByTestId('kinds-kind-old_lease');
    expect(old.props.accessibilityState).toEqual(expect.objectContaining({ checked: true }));
    expect(screen.getByText('PROPERTY & VEHICLE')).toBeTruthy();
    expect(screen.queryByTestId('kinds-kind-note')).toBeNull();
  });
});

describe('a vault that takes one of each (app 0.29.0)', () => {
  it('applies the first of each, so a chip never says more than is asked', () => {
    const f = {
      ...NO_FILTERS,
      people: ['a', 'b'],
      kinds: ['passport', 'will'],
      categories: ['identity', 'legal'],
      statuses: ['expired' as const, 'active' as const],
      visibilities: ['household' as const, 'private' as const],
      tags: ['x', 'y'],
    };
    expect(oneEach(f)).toEqual({
      ...f,
      people: ['a'],
      kinds: ['passport'],
      categories: ['identity'],
      statuses: ['expired'],
      visibilities: ['household'],
    });
    const one = { ...NO_FILTERS, kinds: ['passport'] };
    expect(oneEach(one)).toBe(one);
  });
});

describe('a document’s category, just above its kind (app 0.29.0)', () => {
  it('the first of its facts, its kind in the line under its name', async () => {
    const t = testVault([ORIGIN]);
    libraryDoc(t, { id: 'passport', title: 'Passport', issued_by: 'HM Passport Office' });
    await unlocked(t, <DocumentDetail id="passport" />);
    const facts = await screen.findByTestId('document-facts');
    expect(facts).toHaveTextContent(/^CategoryIdentityIssuing countryHM Passport Office/);
    expect(screen.getByTestId('document-subline')).toHaveTextContent(/Passport/);
    expect(audit()).toEqual([]);
  });

  it('a category the vault names that this app does not know: said as it is, with no icon', async () => {
    const t = testVault([ORIGIN]);
    libraryDoc(t, { id: 'odd', title: 'Odd', category: 'constructor' });
    await unlocked(t, <DocumentDetail id="odd" />);
    expect(await screen.findByTestId('document-category')).toHaveTextContent('Categoryconstructor');
  });

  it('printed in the same order: its category, then its kind', () => {
    const sheet: DetailsSheet = {
      category: 'Identity',
      kind: 'Passport',
      whose: 'Pat',
      status: { value: 'valid', label: 'Valid' } as DetailsSheet['status'],
      whoCanSee: 'Everyone',
      sensitive: false,
      place: null,
      facts: [],
      noteLabel: 'Notes',
      note: null,
    };
    const words = { category: 'Category', kind: 'Kind', whose: 'Whose', status: 'Status', whoCanSee: 'Who', place: 'Where', yes: 'Yes' };
    expect(detailRows(sheet, words).slice(0, 2)).toEqual([
      ['Category', 'Identity'],
      ['Kind', 'Passport'],
    ]);
  });
});

describe('a cabinet’s Topic level, with its category’s icon (app 0.29.0)', () => {
  const folder = (id: string, category: string) => ({ id, name: id, hidden: false, filter: { category } });
  const layout = (levels: CabinetLayout['levels']): CabinetLayout => ({
    levels,
    cabinets: [
      {
        id: 'c',
        name: 'Financial',
        hidden: false,
        drawn: { value: 'financial' },
        drawers: [{ id: 'd', name: 'Me', hidden: false, folders: [folder('f1', 'financial'), folder('f2', 'tax,bills')] }],
      },
    ],
  });

  it('a cabinet, a drawer or a folder stands for its category only where it is the Topic level', () => {
    const top = layout(['topic', 'person', 'year']);
    const [c] = top.cabinets;
    const d = c?.drawers[0];
    if (!c || !d) throw new Error('no cabinet');
    expect(topicOfCabinet(['topic', 'person', 'year'], c)).toBe('financial');
    expect(topicOfCabinet('hand', c)).toBeNull();
    expect(topicOfDrawer(['topic', 'person', 'year'], c, d)).toBeNull();
    // Folders of the Topic level: one category each, a merged one none.
    expect(topicOfFolder(['person', 'year', 'topic'], c, d.folders[0] as never)).toBe('financial');
    expect(topicOfFolder(['person', 'year', 'topic'], c, d.folders[1] as never)).toBeNull();
    // Two levels: drawers and folders, no cabinet's own.
    expect(topicOfCabinet(['topic', 'person'], c)).toBeNull();
    expect(topicOfDrawer(['topic', 'person'], c, { ...d, folders: [folder('f1', 'financial')] } as never)).toBe('financial');
  });

  it('a divider of a topic: its step, or inside a group the one after the group’s', () => {
    expect(stepTopic('topic:medical')).toBe('medical');
    expect(stepTopic('topic:')).toBeNull();
    expect(stepTopic('year:2025')).toBeNull();
    const d = (path: [string, string][]): FolderDivider => ({
      key: path.map(([k]) => k).join('/'),
      kind: 'group',
      name: '',
      from: null,
      to: null,
      count: 1,
      path: path.map(([key, name]) => ({ level: key.startsWith('topic') ? 'topic' : 'year', key, name })),
    });
    expect(dividerTopic(d([['topic:tax', 'Tax']]), false)).toBe('tax');
    expect(dividerTopic(d([['year:2025', '2025'], ['topic:tax', 'Tax']]), true)).toBe('tax');
    expect(dividerTopic(d([['topic:tax', 'Tax'], ['year:2025', '2025']]), true)).toBeNull();
  });
});
