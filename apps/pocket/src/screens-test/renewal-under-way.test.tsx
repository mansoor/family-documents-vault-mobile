import {
  addDays,
  formatDate,
  localToday,
  renewalExpectedDefault,
  type DocumentView,
  type ReminderView,
  type SearchHit,
} from '@fdv/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import AttentionScreen from '../app/attention';
import SearchScreen from '../app/(tabs)/documents';
import Home from '../app/(tabs)/index';
import { DocumentDetail } from '../documents/detail';
import { rowActions } from '../documents/menu';
import { SecureTokenStore } from '../session/store';
import { emit } from '../state/events';
import { familyZoneNow } from '../state/family-time';
import { audit } from '../test-support/a11y';
import { libraryDoc, openSearch, unlocked } from '../test-support/lookup';
import { installed } from '../test-support/render';
import { resetRoutes, routes } from '../test-support/router';
import { capabilities, caps0519, testVault, type TestVault } from '../test-support/vault';

jest.mock(
  'expo-router',
  () => jest.requireActual<typeof import('../test-support/router')>('../test-support/router').routerMock,
);

/**
 * Renewal under way on the phone (app 0.28.0; the vault's 0.9.0-dev.105),
 * as the web has it: beside an expiry reminder on Needs attention, in a
 * document's ⋯ and on its page; Renewing, calmly, with when the new one is
 * expected and who said so; the expected day's question answered with Add
 * the new one, Still waiting or Not needed any more; nothing new on an
 * older vault.
 */

const ORIGIN = 'https://vault.test';

function vault(over: { older?: boolean } = {}): TestVault {
  const t = testVault([ORIGIN]);
  t.caps = capabilities({
    features: {
      ...caps0519().features,
      no_longer_needed: true,
      ...(over.older ? {} : { renewal_under_way: true }),
    },
  });
  return t;
}

const today = () => localToday(familyZoneNow());

/** A passport that ran out ten days ago, as the vault answers it. */
function passport(t: TestVault, over: Partial<DocumentView> = {}): DocumentView {
  return libraryDoc(t, {
    id: 'passport',
    title: 'Passport',
    expires: { date: addDays(today(), -10), precision: 'day' },
    status: { value: 'expired', label: 'Expired' },
    ...over,
  });
}

function reminder(over: Partial<ReminderView> & { id: string }): ReminderView {
  return {
    document_id: 'passport',
    document_title: 'Passport',
    kind: 'derived',
    source: 'expires',
    fire_at: '2026-09-20T00:00:00Z',
    lead_days: 90,
    note: null,
    recurrence: null,
    status: 'due',
    snoozed_until: null,
    label: 'Expired 10 days ago',
    ...over,
  };
}

/** The expected day's question, as the vault lists it. */
const question = (): ReminderView =>
  reminder({
    id: 'q1',
    kind: 'manual',
    source: null,
    lead_days: null,
    note: 'Has the new passport arrived?',
    label: 'Due today',
    renewal: true,
  });

/** As a search finds it. */
const hit = (doc: DocumentView): SearchHit =>
  ({
    document_id: doc.id,
    title: doc.title,
    type_key: doc.type_key,
    category: 'identity',
    owner_member_id: doc.owner_member_id,
    status: doc.status,
    snippet: '',
    matched_in: 'title',
  }) as SearchHit;

/** As another role, whom the phone keeps as signed in so. */
const as = (t: TestVault, role: 'teen' | 'viewer') => async () => {
  t.vault.state.role = role;
  const store = new SecureTokenStore();
  const kept = await store.load();
  await store.save({ ...(kept as NonNullable<typeof kept>), role: role as never });
};

beforeEach(() => {
  installed();
  resetRoutes();
});

describe('Renewal under way beside an expiry reminder', () => {
  it('asks when the new one is expected, three months on unless told, and says it is renewing', async () => {
    const t = vault();
    passport(t);
    t.reminders = [reminder({ id: 'r1' })];
    await unlocked(t, <AttentionScreen />);
    await fireEvent.press(await screen.findByTestId('renewal-mark-r1'));
    const sheet = await screen.findByTestId('renewal-question');
    expect(sheet).toHaveTextContent(/Renewal under way/);
    expect(sheet).toHaveTextContent(/When do you expect the new one\?/);
    const expected = renewalExpectedDefault(today());
    expect(screen.getByTestId('renewal-day').props.value).toBe(formatDate({ date: expected, precision: 'day' }));
    expect(audit()).toEqual([]);
    await fireEvent.press(screen.getByTestId('renewal-save'));
    await waitFor(() =>
      expect(t.library.underWay).toEqual([{ id: 'passport', method: 'POST', body: { expected_on: expected } }]),
    );
    expect(await screen.findByTestId('attention-notice')).toHaveTextContent(/^“Passport” is renewing, expected by /);
    expect(t.library.documents.get('passport')?.status.value).toBe('renewing');
  });

  it('a day gone by, or past two years, is refused before anything is sent; Cancel sends nothing', async () => {
    const t = vault();
    passport(t);
    t.reminders = [reminder({ id: 'r1' })];
    await unlocked(t, <AttentionScreen />);
    await fireEvent.press(await screen.findByTestId('renewal-mark-r1'));
    const day = await screen.findByTestId('renewal-day');
    await fireEvent.changeText(day, formatDate({ date: today(), precision: 'day' }));
    await fireEvent.press(screen.getByTestId('renewal-save'));
    expect(await screen.findByText('Pick a day after today.')).toBeTruthy();
    await fireEvent.changeText(day, formatDate({ date: addDays(today(), 800), precision: 'day' }));
    await fireEvent.press(screen.getByTestId('renewal-save'));
    expect(await screen.findByText('Pick a day within two years.')).toBeTruthy();
    await fireEvent.changeText(day, 'soon');
    await fireEvent.press(screen.getByTestId('renewal-save'));
    expect(await screen.findByText('Pick a day.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('renewal-cancel'));
    await waitFor(() => expect(screen.queryByTestId('renewal-question')).toBeNull());
    expect(t.library.underWay).toEqual([]);
  });

  it('never beside a bill’s due date, nor for a teen on somebody else’s paper; a teen marks their own', async () => {
    const t = vault();
    passport(t, { owner_member_id: 'someone-else' });
    libraryDoc(t, {
      id: 'bill',
      title: 'Water bill',
      type_key: 'utility_bill',
      expires: { date: addDays(today(), -3), precision: 'day' },
      status: { value: 'expired', label: 'Expired' },
    });
    libraryDoc(t, {
      id: 'licence',
      title: 'My licence',
      expires: { date: addDays(today(), 20), precision: 'day' },
      status: { value: 'expiring_soon', label: 'Expiring soon' },
    });
    t.reminders = [
      reminder({ id: 'r1' }),
      reminder({ id: 'r2', document_id: 'bill', document_title: 'Water bill', source: 'due_on' }),
      reminder({ id: 'r3', document_id: 'licence', document_title: 'My licence' }),
    ];
    await unlocked(t, <AttentionScreen />, { before: as(t, 'teen') });
    expect(await screen.findByTestId('renewal-mark-r3')).toBeTruthy();
    expect(screen.queryByTestId('renewal-mark-r1')).toBeNull();
    expect(screen.queryByTestId('renewal-mark-r2')).toBeNull();
  });

  it('an older vault is shown nothing new, and asked nothing more', async () => {
    const t = vault({ older: true });
    passport(t);
    t.reminders = [reminder({ id: 'r1' })];
    await unlocked(t, <AttentionScreen />);
    expect(await screen.findByText('Expired 10 days ago')).toBeTruthy();
    expect(screen.queryByTestId('renewal-mark-r1')).toBeNull();
    expect(t.calls.some((c) => c.endsWith('/api/v1/documents/passport'))).toBe(false);
  });
});

describe('the expected day’s question', () => {
  it('asks in the kind’s words, offering Add the new one, Still waiting and Not needed any more — no snooze, Done or Delete', async () => {
    const t = vault();
    passport(t, {
      status: { value: 'renewing', label: 'Renewing' },
      renewal_under_way: { expected_on: today(), at: '2026-09-01T00:00:00Z', by_name: 'Fake Owner' },
    });
    t.library.statusBefore.set('passport', { value: 'expired', label: 'Expired' });
    t.reminders = [question()];
    await unlocked(t, <AttentionScreen />);
    const row = await screen.findByTestId('reminder-q1');
    expect(row).toHaveTextContent(/Has the new passport arrived\?/);
    expect(await within(row).findByTestId('renewal-wait-q1')).toBeTruthy();
    expect(within(row).getByTestId('renewal-add-q1')).toBeTruthy();
    expect(within(row).getByTestId('renewal-unneeded-q1')).toBeTruthy();
    for (const id of ['done-q1', 'later-q1', 'remove-q1', 'note-q1']) expect(within(row).queryByTestId(id)).toBeNull();
    expect(audit()).toEqual([]);

    // Still waiting: a month on, and said so.
    await fireEvent.press(within(row).getByTestId('renewal-wait-q1'));
    await waitFor(() =>
      expect(t.library.underWay).toEqual([{ id: 'passport', method: 'POST', body: { still_waiting: true } }]),
    );
    expect(await screen.findByTestId('attention-notice')).toHaveTextContent(/^Still waiting for “Passport”\. We ask again on /);

    // Not needed any more: asked first, as its page asks it.
    await fireEvent.press(screen.getByTestId('renewal-unneeded-q1'));
    await fireEvent.changeText(await screen.findByTestId('renewal-unneeded-reason'), 'Not travelling');
    await fireEvent.press(screen.getByTestId('renewal-unneeded-yes'));
    await waitFor(() => expect(t.library.documents.get('passport')?.no_longer_needed?.reason).toBe('Not travelling'));
  });

  it('a viewer is given only Add the new one, which opens its page', async () => {
    const t = vault();
    passport(t, {
      status: { value: 'renewing', label: 'Renewing' },
      renewal_under_way: { expected_on: today(), at: '2026-09-01T00:00:00Z', by_name: null },
    });
    t.reminders = [question()];
    await unlocked(t, <AttentionScreen />, { before: as(t, 'viewer') });
    const add = await screen.findByTestId('renewal-add-q1');
    expect(screen.queryByTestId('renewal-wait-q1')).toBeNull();
    expect(screen.queryByTestId('renewal-unneeded-q1')).toBeNull();
    await fireEvent.press(add);
    expect(routes()).toEqual([{ pathname: '/document/[id]', params: { id: 'passport' } }]);
  });
});

describe('on Home’s alerts', () => {
  it('Renewal under way beside an expiry; the question in its words, with Add the new one and Still waiting', async () => {
    const t = vault();
    passport(t);
    libraryDoc(t, {
      id: 'licence',
      title: 'Licence',
      status: { value: 'renewing', label: 'Renewing' },
      expires: { date: addDays(today(), -2), precision: 'day' },
      renewal_under_way: { expected_on: today(), at: '2026-09-01T00:00:00Z', by_name: 'Fake Owner' },
    });
    t.reminders = [
      reminder({ id: 'r1' }),
      { ...question(), document_id: 'licence', document_title: 'Licence', note: 'Has the new passport arrived?' },
    ];
    await unlocked(t, <Home />);
    await fireEvent.press(await screen.findByTestId('home-renewal-mark-r1'));
    await fireEvent.press(await screen.findByTestId('renewal-save'));
    expect(await screen.findByTestId('home-renewal-said')).toHaveTextContent(/^“Passport” is renewing, expected by /);

    const card = screen.getByTestId('home-alert-q1');
    expect(card).toHaveTextContent(/Has the new passport arrived\?/);
    expect(within(card).getByTestId('renew-licence')).toHaveTextContent('Add the new one');
    await fireEvent.press(within(card).getByTestId('home-renewal-wait-q1'));
    await waitFor(() =>
      expect(t.library.underWay.at(-1)).toEqual({ id: 'licence', method: 'POST', body: { still_waiting: true } }),
    );
    expect(audit()).toEqual([]);
  });
});

describe('on its page', () => {
  it('a paper running out offers it; marked, it says Renewing, expected by when, and who said so', async () => {
    const t = vault();
    passport(t);
    await unlocked(t, <DocumentDetail id="passport" />);
    await fireEvent.press(await screen.findByTestId('document-renewal-mark'));
    await fireEvent.press(await screen.findByTestId('renewal-save'));
    expect(await screen.findByTestId('document-renewal-line')).toHaveTextContent(/^Renewing, expected by /);
    expect(screen.getByTestId('document-renewal-nobody')).toHaveTextContent(
      'Nobody is reminded that it expires. Marked by Fake Owner.',
    );
    expect(screen.getByTestId('document-notice')).toHaveTextContent(/^Marked renewal under way, expected by /);
    // Its status says so, calmly.
    expect(screen.getAllByText('Renewing').length).toBeGreaterThan(0);
  });

  it('Change the day starts from the day it is expected; Stop asks first, then its reminders are back', async () => {
    const t = vault();
    const by = addDays(today(), 40);
    passport(t, {
      status: { value: 'renewing', label: 'Renewing' },
      renewal_under_way: { expected_on: by, at: '2026-09-01T00:00:00Z', by_name: 'Sam' },
    });
    t.library.statusBefore.set('passport', { value: 'expired', label: 'Expired' });
    await unlocked(t, <DocumentDetail id="passport" />);
    expect(await screen.findByTestId('document-renewal-nobody')).toHaveTextContent(/Marked by Sam\.$/);

    await fireEvent.press(screen.getByTestId('document-renewal-change'));
    const day = await screen.findByTestId('renewal-day');
    expect(day.props.value).toBe(formatDate({ date: by, precision: 'day' }));
    const later = addDays(today(), 60);
    await fireEvent.changeText(day, formatDate({ date: later, precision: 'day' }));
    await fireEvent.press(screen.getByTestId('renewal-save'));
    await waitFor(() => expect(t.library.underWay).toEqual([{ id: 'passport', method: 'POST', body: { expected_on: later } }]));
    expect(await screen.findByTestId('document-notice')).toHaveTextContent(/^The new one is now expected by /);

    await fireEvent.press(screen.getByTestId('document-renewal-stop'));
    expect(await screen.findByTestId('renewal-stop-question')).toHaveTextContent(/Stop the renewal\?/);
    expect(audit()).toEqual([]);
    await fireEvent.press(screen.getByTestId('renewal-stop-cancel'));
    expect(t.library.underWay.filter((c) => c.method === 'DELETE')).toEqual([]);
    await fireEvent.press(screen.getByTestId('document-renewal-stop'));
    await fireEvent.press(await screen.findByTestId('renewal-stop-yes'));
    await waitFor(() => expect(t.library.documents.get('passport')?.renewal_under_way).toBeNull());
    expect(await screen.findByTestId('document-notice')).toHaveTextContent(
      'Its renewal is not under way. Its reminders are back.',
    );
  });

  it('a viewer reads that it is renewing, and is offered nothing', async () => {
    const t = vault();
    passport(t, {
      status: { value: 'renewing', label: 'Renewing' },
      renewal_under_way: { expected_on: addDays(today(), 40), at: '2026-09-01T00:00:00Z', by_name: null },
    });
    await unlocked(t, <DocumentDetail id="passport" />, { before: as(t, 'viewer') });
    expect(await screen.findByTestId('document-renewal-line')).toBeTruthy();
    expect(screen.getByTestId('document-renewal-nobody')).toHaveTextContent('Nobody is reminded that it expires.');
    expect(screen.queryByTestId('document-renewal-change')).toBeNull();
    expect(screen.queryByTestId('document-renewal-stop')).toBeNull();
  });

  it('an older vault offers nothing on a paper running out', async () => {
    const t = vault({ older: true });
    passport(t);
    await unlocked(t, <DocumentDetail id="passport" />);
    await screen.findByTestId('document-facts');
    expect(screen.queryByTestId('document-renewal')).toBeNull();
  });
});

describe('its ⋯', () => {
  const who = { role: 'owner' as const, member_id: 'fake-member' };
  const doc = {
    owner_member_id: 'fake-member',
    is_essential: false,
    latest_version_id: 'v1',
    file_removed: false,
    type_key: 'passport',
  };

  it('offers it just before Add a new version, or its stop once under way; a teen only on their own', () => {
    expect(rowActions(who, doc, { collections: false, renewing: false, renewal: 'offer' })).toEqual([
      'share',
      'save',
      'renewal',
      'version',
      'essential',
      'print',
    ]);
    expect(rowActions(who, doc, { collections: false, renewing: false, renewal: 'stop' })).toContain('renewal_stop');
    const teen = { role: 'teen' as const, member_id: 'kim' };
    expect(rowActions(teen, doc, { collections: false, renewing: false, renewal: 'offer' })).not.toContain('renewal');
    expect(rowActions(teen, { ...doc, owner_member_id: 'kim' }, { collections: false, renewing: false, renewal: 'offer' })).toContain(
      'renewal',
    );
    const viewer = { role: 'viewer' as const, member_id: 'v' };
    expect(rowActions(viewer, doc, { collections: false, renewing: false, renewal: 'stop' })).not.toContain('renewal_stop');
  });

  it('marks it from the document’s ⋯, and offers Stop after, asked first', async () => {
    const t = vault();
    const doc = passport(t);
    await unlocked(t, <SearchScreen />);
    t.library.search = () => ({ items: [hit(doc)], sealed: 0 });
    await openSearch();
    await fireEvent.changeText(await screen.findByTestId('search-field'), 'passport');
    await fireEvent.press(await screen.findByTestId('doc-menu-passport'));
    await fireEvent.press(await screen.findByTestId('row-sheet-renewal'));
    expect(await screen.findByTestId('renewal-question')).toHaveTextContent(/When do you expect the new one\?/);
    await fireEvent.press(screen.getByTestId('renewal-save'));
    expect(await screen.findByTestId('row-sheet-said')).toHaveTextContent(/^“Passport” is renewing, expected by /);
    expect(t.library.underWay.map((c) => c.method)).toEqual(['POST']);

    // Under way now: its stop, asked first.
    await fireEvent.press(await screen.findByTestId('row-sheet-renewal_stop'));
    await fireEvent.press(await screen.findByTestId('row-sheet-renewal-stop-yes'));
    expect(await screen.findByTestId('row-sheet-said')).toHaveTextContent(
      '“Passport” is not renewing any more. Its reminders are back.',
    );
    expect(t.library.documents.get('passport')?.renewal_under_way).toBeNull();
    expect(t.library.documents.get('passport')?.status.value).toBe('expired');
  });
});

describe('Renewing among the statuses', () => {
  /** The Documents table, where the vault narrows by status; with Renewing, or an older vault without. */
  function table(older: boolean): TestVault {
    const t = vault({ older });
    t.caps = { ...t.caps, features: { ...t.caps.features, document_table: true, document_filters: true } };
    return t;
  }
  async function openPanel() {
    await openSearch();
    await fireEvent.press(await screen.findByTestId('documents-filters'));
    return screen.findByTestId('filter-status-expired');
  }

  it('the Documents filter offers Renewing after what needs doing, and asks the vault for it', async () => {
    const t = table(false);
    await unlocked(t, <SearchScreen />);
    await openPanel();
    const statuses = screen
      .getAllByTestId(/^filter-status-/)
      .map((c) => String(c.props.testID).replace('filter-status-', ''));
    expect(statuses).toEqual(['expired', 'expiring_soon', 'needs_info', 'renewing', 'active', 'valid', 'no_longer_needed']);
    expect(screen.getByTestId('filter-status-renewing')).toHaveTextContent('Renewing');
    await fireEvent.press(screen.getByTestId('filter-status-renewing'));
    await waitFor(() =>
      expect(t.calls.some((c) => c.includes('/api/v1/documents?') && c.includes('status=renewing'))).toBe(true),
    );
  });

  it('an older vault’s filter has no Renewing', async () => {
    const t = table(true);
    await unlocked(t, <SearchScreen />);
    await openPanel();
    expect(screen.queryByTestId('filter-status-renewing')).toBeNull();
  });
});

describe('after the review', () => {
  const fetched = (t: TestVault, id: string) => t.calls.filter((c) => c === `GET ${ORIGIN}/api/v1/documents/${id}`).length;
  const kindsAsked = (t: TestVault) => t.calls.filter((c) => c.startsWith(`GET ${ORIGIN}/api/v1/document-types`)).length;

  it('asks for the kinds once and each document once; a change elsewhere asks nothing, its own change asks for it alone', async () => {
    const t = vault();
    passport(t);
    t.reminders = [reminder({ id: 'r1' })];
    await unlocked(t, <AttentionScreen />);
    await screen.findByTestId('renewal-mark-r1');
    // The app asks for the kinds elsewhere too (the phone's kept copies): only this screen's are counted.
    expect(fetched(t, 'passport')).toBe(1);
    const kinds = kindsAsked(t);
    const calls = t.calls.length;
    await act(async () => emit('documentChanged', 'something-else'));
    await screen.findByTestId('renewal-mark-r1');
    expect(t.calls.slice(calls).filter((c) => c.includes('/api/v1/documents/') || c.includes('document-types'))).toEqual([]);
    await act(async () => emit('documentChanged', 'passport'));
    await waitFor(() => expect(fetched(t, 'passport')).toBe(2));
    expect(kindsAsked(t)).toBe(kinds);
  });

  it('marked: its document asked for once more, and nothing else again', async () => {
    const t = vault();
    passport(t);
    t.reminders = [reminder({ id: 'r1' })];
    await unlocked(t, <AttentionScreen />);
    await fireEvent.press(await screen.findByTestId('renewal-mark-r1'));
    const kinds = kindsAsked(t);
    await fireEvent.press(await screen.findByTestId('renewal-save'));
    await screen.findByTestId('attention-notice');
    await waitFor(() => expect(fetched(t, 'passport')).toBe(2));
    expect(kindsAsked(t)).toBe(kinds);
  });

  it('Still waiting pressed twice is sent once, on Needs attention and on Home', async () => {
    const t = vault();
    passport(t, {
      status: { value: 'renewing', label: 'Renewing' },
      renewal_under_way: { expected_on: today(), at: '2026-09-01T00:00:00Z', by_name: null },
    });
    t.reminders = [question()];
    await unlocked(t, <AttentionScreen />);
    const wait = await screen.findByTestId('renewal-wait-q1');
    await act(async () => {
      void fireEvent.press(wait);
      void fireEvent.press(wait);
    });
    await screen.findByTestId('attention-notice');
    expect(t.library.underWay.filter((c) => c.body.still_waiting === true)).toHaveLength(1);
  });

  it('on Home too: once, and drawn as on its way meanwhile', async () => {
    const t = vault();
    passport(t, {
      status: { value: 'renewing', label: 'Renewing' },
      renewal_under_way: { expected_on: today(), at: '2026-09-01T00:00:00Z', by_name: null },
    });
    t.reminders = [question()];
    await unlocked(t, <Home />);
    const wait = await screen.findByTestId('home-renewal-wait-q1');
    await act(async () => {
      void fireEvent.press(wait);
      void fireEvent.press(wait);
    });
    expect(await screen.findByTestId('home-renewal-said')).toHaveTextContent(/^Still waiting for “Passport”/);
    expect(t.library.underWay.filter((c) => c.body.still_waiting === true)).toHaveLength(1);
    expect(screen.getByTestId('home-renewal-wait-q1').props.accessibilityState).toEqual({ disabled: false, busy: false });
  });

  it('its document not to be had: an owner still answers the question; a teen is given Add the new one only', async () => {
    const t = vault();
    // Not in the vault's library: GET /documents/gone fails.
    t.reminders = [{ ...question(), document_id: 'gone' }];
    await unlocked(t, <AttentionScreen />);
    expect(await screen.findByTestId('renewal-wait-q1')).toBeTruthy();
    expect(screen.getByTestId('renewal-unneeded-q1')).toBeTruthy();
  });

  it('…and a teen, without it, is not', async () => {
    const t = vault();
    t.reminders = [{ ...question(), document_id: 'gone' }];
    await unlocked(t, <AttentionScreen />, { before: as(t, 'teen') });
    await screen.findByTestId('renewal-add-q1');
    await waitFor(() => expect(t.calls.some((c) => c.endsWith('/api/v1/documents/gone'))).toBe(true));
    expect(screen.queryByTestId('renewal-wait-q1')).toBeNull();
    expect(screen.queryByTestId('renewal-unneeded-q1')).toBeNull();
  });
});
