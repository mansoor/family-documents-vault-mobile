import { ApiRequestError, NetworkError } from '@fdv/client';
import {
  can,
  expectedByWords,
  localToday,
  NOTE_KIND,
  radii,
  RENEWAL_STOP_LABEL,
  RENEWAL_UNDER_WAY_LABEL,
  sharedOutsideWords,
  TAP_MIN,
  type CollectionView,
  type DocumentTypeView,
  type DocumentView,
  type Role,
} from '@fdv/shared';
import { useRouter } from 'expo-router';
import {
  CalendarClock,
  CalendarX,
  Download,
  Ellipsis,
  EllipsisVertical,
  Eye,
  FilePlus,
  FolderMinus,
  FolderPlus,
  Pencil,
  Printer,
  Share2,
  Star,
  StarOff,
  type LucideIcon,
} from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { focusOn } from '../capture/add-button';
import { isCaregiverPaper } from '../caregivers/rules';
import { mayChangeCollection } from '../collections/rules';
import { renewWords } from '../capture/renew-words';
import { wordsFor } from '../errors/words';
import { useCapture } from '../state/capture';
import { emit } from '../state/events';
import { useEssentials } from '../state/essentials';
import { useLock } from '../state/lock';
import { useFamilyZone } from '../state/family-time';
import { useStepUp } from '../state/step-up';
import { useVault } from '../state/vault';
import { Button, Notice, Text } from '../ui';
import { saveVersion, setEssential, showDocument, type ActionDeps } from './actions';
import { changed, mayChangeDoc, RenewalBody, renewalOfferedHere, renewalOn } from './renewal-under-way';
import { isStepUpRequired } from './note-confirm';
import { latestOf } from './online';
import { warnedAboutCopies } from './save-copy';
import { ConfirmBody } from '../ui/confirm';
import { Sheet } from '../ui/sheet';
import { sp } from '../ui/space';
import { useColours, useStyles, type Palette } from '../ui/theme';
import { PrintFromMenu } from '../print/document-print';
import { mayPrint } from '../print/document-sheet';
import { useSensitiveConfirm } from '../sharing/sensitive-confirm';
import { ShareSheet } from '../sharing/share-sheet';

/**
 * A menu on every row (5.36): a ⋯ beside each document in a list, and a
 * long press on the row, open a sheet of what its page offers — without
 * going there first. Only what would not be refused is drawn; the vault
 * decides regardless.
 */

export type RowAction =
  | 'edit'
  | 'show'
  | 'share'
  | 'save'
  | 'version'
  | 'essential'
  | 'collect'
  | 'print'
  | 'renewal'
  | 'renewal_stop'
  | 'remove';

/**
 * On a collection's page, for its maker (P9, as the web's 0.9.0): Remove
 * from this collection. `onRemove` takes it out and answers what went
 * wrong, in words, or null.
 */
export interface RemoveFrom {
  onRemove: () => Promise<string | null>;
  /** The collection's name, for the question asked first (R2). */
  collection: string;
  /** Who else stops seeing it: a collection shared outside the family. */
  warning?: string | null;
}

/**
 * What the ⋯ offers for one document (A14), in order. With no document yet
 * (a search hit's is still on its way), nothing until it comes.
 *
 *  - No Open: a tap on the row opens it (the owner's tidy-up of 11 Nov
 *    2026). Share takes its place, just below Show, for whoever may share.
 *  - Edit, first, where the list asks for it (Notes): for whoever may
 *    change it.
 *  - Show (Show mode) for an Essential, Save a copy for anything with a file.
 *  - Somebody who changes nothing — a viewer, and so a guest — is given
 *    what they came for, as on the web: Open and Save a copy. They keep
 *    nothing on a phone and make no collections.
 *  - Add a new version, and Essential (which is what a phone keeps
 *    offline), for whoever may change it: a teen, their own.
 *  - Add to a collection when the vault has collections and the person
 *    makes them.
 *  - A note (a vault of 0.9.0) has no file: no version, and nothing for
 *    the phone to keep, so it is not made an Essential here either.
 *  - A paper seen only as somebody's caregiver (H1b, `caregiver: true`)
 *    is read, and a copy saved: nothing else — no edit, share, version,
 *    Essential, collection, print, or Show from a copy kept on the phone.
 *  - Print after the rest (app 0.25.0, the owner's request of 24 Nov
 *    2026), by its page's own rule (`mayPrint`): for anybody else who sees
 *    it, a viewer too; a note once its words are here, or are given after
 *    "Confirm it's you". What was there keeps its place, as on its page.
 *  - Renewal under way (app 0.28.0, the vault's 0.9.0-dev.105), just
 *    before Add a new version as on the web, where `renewal` says it is
 *    offered (`offer`: a paper running out), or under way already (`stop`):
 *    for whoever may change it.
 */
export function rowActions(
  who: { role: Role; member_id: string } | null,
  doc:
    | (Pick<DocumentView, 'owner_member_id' | 'is_essential' | 'latest_version_id' | 'file_removed'> & {
        type_key?: string | null;
        caregiver?: true | undefined;
        notes?: string | null;
        confirm_to_read?: unknown;
      })
    | null,
  opts: { collections: boolean; renewing: boolean; edit?: boolean; renewal?: 'offer' | 'stop' | null },
): RowAction[] {
  const actions: RowAction[] = [];
  if (!who || !doc) return actions;
  // A file a restore found removed for good is none to show or save (5.24).
  const note = doc.type_key === NOTE_KIND;
  // A note has no file, whatever a list says of its versions.
  const hasFile = doc.latest_version_id !== null && doc.file_removed !== true && !note;
  if (isCaregiverPaper(doc)) return hasFile ? ['save'] : [];
  const changes = can(who.role, 'document.edit');
  const mayChange = who.role !== 'teen' || doc.owner_member_id === who.member_id;
  if (opts.edit && changes && mayChange) actions.push('edit');
  if (hasFile && changes && doc.is_essential) actions.push('show');
  if (can(who.role, 'document.share')) actions.push('share');
  if (hasFile) actions.push('save');
  if (changes) {
    if (mayChange && opts.renewal === 'offer') actions.push('renewal');
    if (mayChange && opts.renewal === 'stop') actions.push('renewal_stop');
    if (mayChange && can(who.role, 'document.add') && !opts.renewing && !note) actions.push('version');
    if (mayChange && !note) actions.push('essential');
    if (opts.collections && can(who.role, 'collection.manage')) actions.push('collect');
  }
  const printed = { type_key: doc.type_key ?? null, notes: doc.notes ?? null, confirm_to_read: doc.confirm_to_read };
  if (mayPrint(printed, { asking: true })) actions.push('print');
  return actions;
}

/** The newer of two copies of a document, by when it last changed; the second when they tie. */
function newer(a: DocumentView | null, b: DocumentView | null): DocumentView | null {
  if (!a || !b) return b ?? a;
  return Date.parse(a.updated_at) > Date.parse(b.updated_at) ? a : b;
}

/**
 * A row's ⋯ and its sheet: the button, a way for the row's long press to
 * open it, and the sheet while it is open. Closed, the focus goes back to
 * the ⋯ once the sheet's window has gone.
 *
 * The row keeps the newest copy of its document the sheet had — fetched,
 * or saved by it — so that opened again, the sheet starts from that and
 * not from the list's, which nobody reloaded: an Essential made a moment
 * ago is offered as one (U536-02).
 *
 * `vertical`: the ⋮ at the top of a document's pages (app 0.24.0, the
 * owner's ask of 24 Nov 2026) — the same sheet, drawn as ⋮ in the corner
 * where the pages' ✕ was, with its own test ID.
 *
 * Print (app 0.25.0) is asked in the sheet itself (`PrintFromMenu`), as
 * its page asks it in its ⋯'s; a note that asks "Confirm it's you" before
 * the vault gives anything of it is said so there, with the button that asks.
 */
export function useDocumentMenu(props: {
  id: string;
  title: string;
  doc?: DocumentView | null;
  remove?: RemoveFrom | undefined;
  /** Edit offered first (Notes' ⋯). */
  edit?: boolean;
  vertical?: { testID: string };
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // Share opens its own sheet once the menu's has gone: one sheet at a time.
  const [sharing, setSharing] = useState<DocumentView | null>(null);
  const [latest, setLatest] = useState<DocumentView | null>(null);
  const button = useRef<View>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const close = useCallback((back: boolean) => {
    setOpen(false);
    if (!back) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      focusOn(button);
    }, 300);
  }, []);
  const show = useCallback(() => setOpen(true), []);
  const colours = useColours();
  const styles = useStyles(makeStyles);
  const Icon = props.vertical ? EllipsisVertical : Ellipsis;
  const menuButton = (
    <Pressable
      ref={button}
      testID={props.vertical?.testID ?? `doc-menu-${props.id}`}
      accessibilityRole="button"
      accessibilityLabel={t('row.menu', { title: props.title })}
      accessibilityState={{ expanded: open }}
      hitSlop={4}
      onPress={show}
      style={({ pressed }) => [styles.more, pressed ? styles.pressed : null]}
    >
      <Icon
        color={props.vertical ? colours.ink : colours.inkSoft}
        size={props.vertical ? 22 : 24}
        accessibilityElementsHidden
        importantForAccessibility="no"
      />
    </Pressable>
  );
  const sheet = open ? (
    <DocumentMenu
      id={props.id}
      title={props.title}
      doc={newer(props.doc ?? null, latest)}
      onDoc={setLatest}
      remove={props.remove}
      edit={props.edit === true}
      onShare={(d) => {
        close(false);
        setSharing(d);
      }}
      onClose={close}
    />
  ) : sharing ? (
    <ShareSheet
      target={{
        kind: 'document',
        id: props.id,
        title: props.title,
        note: sharing.type_key === NOTE_KIND,
        onlyMe: sharing.visibility === 'private',
        // Sensitive, all said (H1a): the vault's own answer, as the web's row sheet asks it.
        sensitive: sharing.sensitive_effective === true,
      }}
      onClose={() => {
        setSharing(null);
        close(true);
      }}
    />
  ) : null;
  return { open: show, button: menuButton, sheet };
}

const ICONS: Record<RowAction, LucideIcon> = {
  edit: Pencil,
  show: Eye,
  share: Share2,
  save: Download,
  version: FilePlus,
  essential: Star,
  collect: FolderPlus,
  print: Printer,
  renewal: CalendarClock,
  renewal_stop: CalendarX,
  remove: FolderMinus,
};

type Said = { tone: 'ok' | 'warn'; text: string };

/**
 * The sheet: the document's name, what may be done with it, and what came
 * of it. The document is asked of the vault as it opens — a search hit
 * has none, and an Essential is changed from the vault's own copy, never
 * from one that may be stale — and, without a connection, it is the newer
 * of the copy this phone keeps and the one it was opened with. While
 * something is on its way, the sheet stays open: what came of it is said
 * here, the vault's warnings among them (U536-01).
 */
function DocumentMenu(props: {
  id: string;
  title: string;
  doc: DocumentView | null;
  /** The vault's newest copy, as the sheet fetched or saved it. */
  onDoc: (doc: DocumentView) => void;
  remove?: RemoveFrom | undefined;
  edit: boolean;
  /** Share chosen: the menu closes, and the share sheet opens for this document. */
  onShare: (doc: DocumentView) => void;
  /** `back`: the focus goes back to the ⋯ (nothing else took it). */
  onClose: (back: boolean) => void;
}) {
  const colours = useColours();
  const styles = useStyles(makeStyles);
  const { id, title } = props;
  const { t } = useTranslation();
  const router = useRouter();
  const { withToken, offline, who, caps } = useVault();
  const { guarded } = useStepUp();
  const essentials = useEssentials();
  const capture = useCapture();
  const lock = useLock();
  const kept = essentials.items.find((i) => i.id === id)?.document ?? null;
  const [doc, setDoc] = useState<DocumentView | null>(() => newer(kept, props.doc));
  // A paper seen only as somebody's caregiver (H1b) is not asked for again: the vault writes each
  // GET /documents/{id} through a grant down as a look, which its person reads. What the list knew
  // is enough — a copy saved is all it offers.
  const caregiver = isCaregiverPaper(props.doc);
  // The vault has answered (or could not): until then, nothing is changed from a copy that may be stale.
  const [fetched, setFetched] = useState(caregiver);
  const [said, setSaid] = useState<Said | null>(null);
  const [busy, setBusy] = useState<RowAction | null>(null);
  // An Add to a collection on its way (U536-01).
  const [adding, setAdding] = useState(false);
  const [warning, setWarning] = useState(false);
  const [picking, setPicking] = useState(false);
  // Asked first (R2): taking it out of a collection, its copies off phones, or a renewal stopped.
  const [confirming, setConfirming] = useState<'remove' | 'essential' | 'renewal_stop' | null>(null);
  // Renewal under way (app 0.28.0): its question, asked in this sheet, and its answer on its way.
  const [marking, setMarking] = useState(false);
  const [markBusy, setMarkBusy] = useState(false);
  const zone = useFamilyZone();
  // Print (app 0.25.0): what its page's Print asks, in this sheet.
  const [printing, setPrinting] = useState(false);
  // Print getting it ready (fetching, "Confirm it's you"): Back and a tap outside wait for it.
  const [preparing, setPreparing] = useState(false);
  // A note whose words wait for "Confirm it's you" (0.9.0-dev.87): the vault gave nothing without it.
  const [asks, setAsks] = useState(false);
  const [confirmingDoc, setConfirmingDoc] = useState(false);
  const first = useRef<View>(null);
  const { onDoc } = props;

  const fromVault = useCallback(
    (d: DocumentView) => {
      setDoc(d);
      onDoc(d);
    },
    [onDoc],
  );
  const fetchDoc = useCallback(async () => {
    try {
      fromVault(await withToken((a, token) => a.document(token, id)));
    } catch (err) {
      // Not now: what the list knew stands. A note that asks first is said so, with the button that asks.
      if (isStepUpRequired(err)) setAsks(true);
    } finally {
      setFetched(true);
    }
  }, [withToken, id, fromVault]);
  /** "Confirm it's you" pressed, for a note that asks: read again, as its page reads it. */
  const confirmDoc = async () => {
    if (confirmingDoc) return;
    setSaid(null);
    setConfirmingDoc(true);
    try {
      const d = await guarded((a, token) => a.document(token, id));
      if (d === null) return warn(t('edit.notConfirmed'));
      setAsks(false);
      fromVault(d);
    } catch (err) {
      warn(err instanceof NetworkError ? t('document.needsConnection') : wordsFor(err, t));
    } finally {
      setConfirmingDoc(false);
    }
  };
  useEffect(() => {
    if (offline || caregiver) return;
    // Asked once it opens; the state is set when the vault answers.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchDoc();
  }, [fetchDoc, offline, caregiver]);

  const renewing = capture.queue.some((i) => i.kind === 'version' && i.target === id);
  // Renewal under way (app 0.28.0): from the vault's own copy, online, and its kind asked for only
  // for a paper running out that the person may change — as the web's ⋯ asks it.
  const renewalHere = renewalOn(caps) && fetched && !offline && !!doc && !caregiver;
  const changesIt = !!doc && mayChangeDoc(who, doc);
  const mightRenew =
    renewalHere &&
    changesIt &&
    !doc?.renewal_under_way &&
    !!doc?.expires &&
    (doc.status.value === 'expired' || doc.status.value === 'expiring_soon');
  const [types, setTypes] = useState<readonly DocumentTypeView[] | null>(null);
  useEffect(() => {
    if (!mightRenew || types !== null) return;
    let gone = false;
    withToken((a, token) => a.documentTypes(token)).then(
      (r) => {
        if (!gone) setTypes(r.items);
      },
      // Not known, not offered: its page still offers it.
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [mightRenew, types, withToken]);
  const kind = doc?.type_key ? types?.find((x) => x.key === doc.type_key) : undefined;
  const renewal =
    !renewalHere || !doc
      ? null
      : doc.renewal_under_way
        ? 'stop'
        : renewalOfferedHere(doc, kind, changesIt)
          ? 'offer'
          : null;
  const actions: RowAction[] = [
    ...rowActions(who, doc, { collections: caps?.features.collections === true, renewing, edit: props.edit, renewal }),
    ...(props.remove && !isCaregiverPaper(doc) ? (['remove'] as const) : []),
  ];
  const deps: ActionDeps = {
    withToken,
    guarded,
    offline,
    keptVersion: essentials.keptVersion,
    push: (to) => router.push(to),
    away: lock.away,
  };
  const warn = (text: string) => setSaid({ tone: 'warn', text });
  const working = busy !== null || adding || confirmingDoc || (printing && preparing) || markBusy;
  // Back and a tap outside wait, as Done does, for what is on its way.
  const leave = () => {
    if (!working) props.onClose(true);
  };

  const run = async (action: RowAction, task: () => Promise<void>) => {
    if (busy) return;
    setSaid(null);
    setBusy(action);
    try {
      await task();
    } finally {
      setBusy(null);
    }
  };

  const doSave = () =>
    run('save', async () => {
      setWarning(false);
      if (offline) return warn(t('document.needsConnection'));
      try {
        const latest = latestOf((await withToken((a, token) => a.versions(token, id))).items);
        if (!latest) return warn(t('document.saveFailed'));
        const outcome = await saveVersion(deps, latest);
        if (typeof outcome === 'object') warn(t(outcome.failed));
        // Handed over: done with.
        else if (outcome === 'saved') props.onClose(true);
      } catch (err) {
        warn(err instanceof NetworkError ? t('document.needsConnection') : t('document.saveFailed'));
      }
    });

  const choose = (action: RowAction) => {
    switch (action) {
      case 'edit':
        if (offline) return warn(t('document.needsConnection'));
        props.onClose(false);
        router.push({ pathname: '/edit/[id]', params: { id } });
        return;
      case 'share':
        if (offline || !doc) return warn(t('document.needsConnection'));
        props.onShare(doc);
        return;
      case 'show':
        void run('show', async () => {
          const problem = await showDocument(deps, id, doc?.latest_version_id ?? null);
          if (problem) warn(t(problem));
          else props.onClose(false);
        });
        return;
      case 'save':
        // The first time, it says the copy is outside the vault's protection.
        if (!warnedAboutCopies()) setWarning(true);
        else void doSave();
        return;
      case 'version':
        void run('version', async () => {
          const outcome = await capture.renew(id);
          if (outcome === 'card') {
            props.onClose(false);
            router.push('/capture');
            return;
          }
          const words = renewWords(outcome, t);
          if (words) setSaid(words);
        });
        return;
      case 'essential':
        if (!doc) return;
        if (doc.is_essential) {
          setSaid(null);
          setConfirming('essential');
          return;
        }
        toggleEssential();
        return;
      case 'collect':
        if (offline) return warn(t('document.needsConnection'));
        setSaid(null);
        setPicking(true);
        return;
      case 'print':
        // Online only, as its page's ⋯ is: offline, its page offers no Print, kept on the phone or not.
        if (offline) return warn(t('print.needsConnection'));
        setSaid(null);
        setPrinting(true);
        return;
      case 'remove':
        if (offline || !props.remove) return warn(t('document.needsConnection'));
        setSaid(null);
        setConfirming('remove');
        return;
      case 'renewal':
        if (offline) return warn(t('document.needsConnection'));
        setSaid(null);
        setMarking(true);
        return;
      case 'renewal_stop':
        if (offline) return warn(t('document.needsConnection'));
        setSaid(null);
        setConfirming('renewal_stop');
        return;
    }
  };

  /** "Stop: renewal not under way", once asked: its reminders come back as they were. */
  const stopRenewal = () =>
    run('renewal_stop', async () => {
      try {
        const saved = await withToken((a, token) => a.stopRenewal(token, id));
        setConfirming(null);
        fromVault(saved);
        changed(id);
        setSaid({ tone: 'ok', text: t('renewing.stoppedRow', { title }) });
      } catch (err) {
        setConfirming(null);
        warn(err instanceof NetworkError ? t('document.needsConnection') : wordsFor(err, t));
      }
    });

  const toggleEssential = () => {
    if (!doc) return;
    void run('essential', async () => {
          const value = !doc.is_essential;
          const outcome = await setEssential(deps, doc, value, t);
          if (outcome.kind === 'saved') {
            fromVault(outcome.doc);
            // Its page, the lists and the copies kept on this phone follow now, not
            // at the next start: from the pages' ⋮, ← lands on that page.
            emit('documentChanged', outcome.doc.id, outcome.doc.is_essential);
            setSaid({ tone: 'ok', text: t(value ? 'row.essentialMade' : 'row.essentialTaken') });
          } else if (outcome.kind === 'conflict') {
            warn(t('document.conflict'));
            await fetchDoc();
          } else if (outcome.kind === 'failed') warn(outcome.words);
    });
  };

  const label = (action: RowAction): string => {
    switch (action) {
      case 'edit':
        return t('row.edit');
      case 'show':
        return t('document.show');
      case 'share':
        return t('share.menu');
      case 'save':
        return t('document.saveCopy');
      case 'version':
        return t('document.addVersion');
      case 'essential':
        return doc?.is_essential ? t('row.essentialOff') : t('row.essentialOn');
      case 'collect':
        return t('row.collect');
      case 'print':
        return t('print.menu');
      case 'renewal':
        return RENEWAL_UNDER_WAY_LABEL;
      case 'renewal_stop':
        return RENEWAL_STOP_LABEL;
      case 'remove':
        return t('row.removeFrom');
    }
  };

  return (
    <Sheet
      visible
      onClose={leave}
      testID="row-sheet"
      outside="row-sheet-outside"
      tall
      onShow={() => focusOn(first)}
    >
      <Text variant="screen">{title}</Text>
      {/* At the largest text the choices scroll rather than run off the screen. */}
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        {said ? (
          <Notice tone={said.tone} testID="row-sheet-said">
            {said.text}
          </Notice>
        ) : null}
        {confirming === 'remove' && props.remove ? (
          <ConfirmBody
            title={t('collection.removeTitle', { name: props.remove.collection })}
            words={t('collection.removeWords', { title })}
            warning={props.remove.warning ?? null}
            icon={FolderMinus}
            confirmLabel={t('collection.removeYes')}
            busy={busy === 'remove'}
            onConfirm={() =>
              void run('remove', async () => {
                const problem = await props.remove?.onRemove();
                if (problem) {
                  setConfirming(null);
                  warn(problem);
                } else props.onClose(false);
              })
            }
            onCancel={() => setConfirming(null)}
            confirmID="row-sheet-remove-yes"
            cancelID="row-sheet-remove-cancel"
          />
        ) : confirming === 'essential' ? (
          <ConfirmBody
            title={t('document.essentialOffTitle')}
            words={t('document.essentialOffWords')}
            icon={StarOff}
            confirmLabel={t('document.essentialOffYes')}
            busy={busy === 'essential'}
            onConfirm={() => {
              setConfirming(null);
              toggleEssential();
            }}
            onCancel={() => setConfirming(null)}
            confirmID="row-sheet-essential-yes"
            cancelID="row-sheet-essential-cancel"
          />
        ) : confirming === 'renewal_stop' ? (
          <ConfirmBody
            title={t('renewing.stopTitle')}
            words={t('renewing.stopWords', { title })}
            icon={CalendarX}
            confirmLabel={RENEWAL_STOP_LABEL}
            busy={busy === 'renewal_stop'}
            onConfirm={() => void stopRenewal()}
            onCancel={() => setConfirming(null)}
            confirmID="row-sheet-renewal-stop-yes"
            cancelID="row-sheet-renewal-stop-cancel"
          />
        ) : marking && doc ? (
          <RenewalBody
            id={id}
            title={title}
            was={null}
            onBusy={setMarkBusy}
            onCancel={() => setMarking(false)}
            onDone={(saved) => {
              setMarking(false);
              fromVault(saved);
              changed(id);
              const by = saved.renewal_under_way?.expected_on;
              setSaid({
                tone: 'ok',
                text: by
                  ? t('renewing.marked', { title, by: expectedByWords(by, localToday(zone)) })
                  : t('renewing.markedSoon', { title }),
              });
            }}
          />
        ) : printing ? (
          <PrintFromMenu
            id={id}
            deps={deps}
            onDone={(s) => {
              setPrinting(false);
              // Printed: done with. Anything to say is said here.
              if (s) setSaid(s);
              else props.onClose(true);
            }}
            onCancel={() => setPrinting(false)}
            onBusy={setPreparing}
          />
        ) : picking ? (
          <CollectionPicker
            id={id}
            title={title}
            role={who?.role ?? null}
            onBusy={setAdding}
            onAdded={(s) => setSaid(s)}
          />
        ) : actions.length === 0 ? (
          // A search hit's document is on its way: what it offers depends on it.
          fetched && asks && !offline ? (
            <Notice tone="info" testID="row-sheet-asks">
              <Text>{t('document.noteAsks')}</Text>
              <Button
                label={t('stepUp.title')}
                busy={confirmingDoc}
                onPress={() => void confirmDoc()}
                testID="row-sheet-confirm"
              />
            </Notice>
          ) : fetched ? (
            <Text tone="soft" testID="row-sheet-nothing">
              {caregiver ? t('caregivers.nothingHere') : t('document.needsConnection')}
            </Text>
          ) : (
            <ActivityIndicator color={colours.accent} accessibilityLabel={t('common.loading')} testID="row-sheet-loading" />
          )
        ) : (
          <View accessibilityRole="menu" accessibilityLabel={title} style={styles.choices}>
            {actions.map((action, i) => {
              const Icon = action === 'essential' && doc?.is_essential ? StarOff : ICONS[action];
              return (
                <Choice
                  key={action}
                  ref={i === 0 ? first : undefined}
                  testID={`row-sheet-${action}`}
                  label={label(action)}
                  detail={action === 'essential' ? t('document.essentialHint') : undefined}
                  busy={busy === action}
                  // Essential is changed from the vault's copy, once it has come (U536-02).
                  disabled={busy !== null || (action === 'essential' && !offline && !fetched)}
                  onPress={() => choose(action)}
                  icon={
                    <Icon
                      color={colours.accent}
                      size={22}
                      accessibilityElementsHidden
                      importantForAccessibility="no"
                    />
                  }
                />
              );
            })}
          </View>
        )}
        {warning ? (
          <Notice tone="warn" announce={t('document.saveWarning')}>
            <Text testID="row-sheet-save-warning">{t('document.saveWarning')}</Text>
            <Button testID="row-sheet-save-anyway" label={t('document.saveAnyway')} onPress={() => void doSave()} />
            <Button kind="quiet" label={t('document.saveCancel')} onPress={() => setWarning(false)} />
          </Notice>
        ) : null}
      </ScrollView>
      <Button
        kind="quiet"
        label={picking || said?.tone === 'ok' ? t('row.done') : t('common.cancel')}
        disabled={working}
        onPress={leave}
        testID="row-sheet-cancel"
      />
    </Sheet>
  );
}

function Choice({
  ref,
  ...props
}: {
  ref?: Ref<View> | undefined;
  testID: string;
  label: string;
  /** Said under the label, and read out after it. */
  detail?: string | undefined;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
  icon: ReactNode;
}) {
  const styles = useStyles(makeStyles);
  return (
    <Pressable
      ref={ref}
      testID={props.testID}
      accessibilityRole="menuitem"
      accessibilityLabel={props.label}
      {...(props.detail ? { accessibilityHint: props.detail } : {})}
      accessibilityState={{ disabled: props.disabled, busy: props.busy }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={({ pressed }) => [styles.choice, props.disabled ? styles.disabled : null, pressed ? styles.pressed : null]}
    >
      <View style={styles.icon}>{props.icon}</View>
      <View style={styles.label}>
        <Text weight="600" role="text">
          {props.label}
        </Text>
        {props.detail ? (
          <Text variant="secondary" tone="soft" role="text">
            {props.detail}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * Add to a collection (5.15's, on the phone): the collections this person
 * made and may still change (A18), or manages (app 0.10.0) — only they put
 * things in it — each with how many of its documents they can see, and where one
 * is shared outside the family, that (5.19), heard with its Add button
 * too (the web's W519-3). Those they made for people they are no longer
 * one of are said to be so, not that there are none. The vault's answer
 * says who else will now see it (5.33): a viewer the collection is given
 * to; the sheet waits for it. A sensitive document that a link keeping up
 * with the collection would send outside the family is asked about first
 * (0.9.0-dev.41, H1a), in the vault's words.
 */
function CollectionPicker(props: {
  id: string;
  title: string;
  role: Role | null;
  /** An add is on its way, or done with. */
  onBusy: (busy: boolean) => void;
  onAdded: (said: Said) => void;
}) {
  const styles = useStyles(makeStyles);
  const { t } = useTranslation();
  const { withToken, caps } = useVault();
  const [data, setData] = useState<{ collections: CollectionView[]; on: Set<string> } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  // A sensitive document its collection's link would send outside the family asks first (H1a).
  const confirm = useSensitiveConfirm({
    title: t('sensitive.putInTitle'),
    confirmLabel: t('sensitive.putInYes'),
    id: 'row-collect-sensitive',
  });

  const load = useCallback(async () => {
    try {
      const [all, onIt] = await withToken((a, token) =>
        Promise.all([a.collections(token), a.documentCollections(token, props.id)]),
      );
      setData({ collections: all.items, on: new Set(onIt.items.map((c) => c.id)) });
    } catch (err) {
      setProblem(wordsFor(err, t));
    }
  }, [withToken, props.id, t]);
  useEffect(() => {
    // Asked once the picker opens; the state is set when the vault answers.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const role = props.role;
  // Theirs to put documents in (A18): made by them, in its audience, or chosen to manage it (0.10.0).
  const mine = (data?.collections ?? []).filter((c) => mayChangeCollection(caps, role, c));
  // Made by them, for people they are no longer one of (A18): theirs to delete, not to add to.
  const outgrown = (data?.collections ?? []).filter((c) => c.mine && !mayChangeCollection(caps, role, c)).length;

  const add = async (collection: CollectionView) => {
    if (adding) return;
    setAdding(collection.id);
    props.onBusy(true);
    setProblem(null);
    try {
      const after = await confirm.ask((confirmed) =>
        withToken((a, token) =>
          a.addToCollection(token, collection.id, [props.id], confirmed ? { confirm_sensitive: true } : {}),
        ),
      );
      if (!after) return;
      // Its page and the list of collections, if open behind, look again (P9).
      emit('collectionChanged', collection.id);
      setData((d) =>
        d
          ? {
              collections: d.collections.map((c) => (c.id === after.id ? { ...c, item_count: after.item_count } : c)),
              on: new Set([...d.on, after.id]),
            }
          : d,
      );
      props.onAdded({
        tone: 'ok',
        text: [t('row.collected', { title: props.title, name: after.name }), ...(after.warnings ?? [])].join(' '),
      });
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 404) {
        // The collection may be what has gone: the person's collections as they are now say.
        const now = await withToken((a, token) => a.collections(token)).catch(() => null);
        if (now && !now.items.some((c) => c.id === collection.id)) {
          setData((d) => (d ? { ...d, collections: now.items } : d));
          setProblem(t('row.collectionGone', { name: collection.name }));
          return;
        }
      }
      setProblem(wordsFor(err, t));
    } finally {
      setAdding(null);
      props.onBusy(false);
    }
  };

  // Asked in the list's place, until answered.
  if (confirm.body) {
    return (
      <View style={styles.choices} testID="row-collections">
        {confirm.body}
      </View>
    );
  }
  return (
    <View style={styles.choices} testID="row-collections">
      <Text weight="600">{t('row.collectTitle', { title: props.title })}</Text>
      {problem ? (
        <Text tone="danger" role="alert">
          {problem}
        </Text>
      ) : null}
      {data === null && !problem ? <Text tone="soft">{t('row.collectLoading')}</Text> : null}
      {data !== null && mine.length === 0 ? (
        <Text tone="soft" testID="row-collections-none">
          {outgrown > 0
            ? t('row.collectOutgrown', { count: outgrown })
            : t(caps?.features.collection_managers === true ? 'row.collectNoneManagers' : 'row.collectNone')}
        </Text>
      ) : null}
      {mine.map((c) => (
        <View key={c.id} style={styles.collection} testID={`row-collection-${c.id}`}>
          <View style={styles.flex}>
            <Text weight="600">{c.name}</Text>
            <Text variant="secondary" tone="soft">
              {t('row.documents', { count: c.item_count })}
            </Text>
            {c.shared_outside ? (
              <Text variant="secondary" tone="warn">
                {sharedOutsideWords(c.shared_outside, role)}
              </Text>
            ) : null}
          </View>
          {data?.on.has(c.id) ? (
            <Text variant="secondary" tone="soft" testID={`row-collection-in-${c.id}`}>
              {t('row.collectIn')}
            </Text>
          ) : (
            <Button
              kind="quiet"
              label={t('row.collectAdd')}
              accessibilityLabel={t('row.collectAddTo', { name: c.name })}
              // Shared outside the family: said with the button, before anything goes (S536-02).
              {...(c.shared_outside ? { hint: sharedOutsideWords(c.shared_outside, role) } : {})}
              busy={adding === c.id}
              disabled={adding !== null}
              onPress={() => void add(c)}
              testID={`row-collection-add-${c.id}`}
            />
          )}
        </View>
      ))}
    </View>
  );
}

const makeStyles = (colours: Palette) =>
  StyleSheet.create({
    more: { minWidth: TAP_MIN, minHeight: TAP_MIN, alignItems: 'center', justifyContent: 'center' },
    pressed: { opacity: 0.8 },
    disabled: { opacity: 0.5 },
    scroll: { flexGrow: 0, flexShrink: 1 },
    content: { gap: sp(12) },
    choices: { gap: sp(8) },
    choice: {
      minHeight: TAP_MIN + 12,
      flexDirection: 'row',
      alignItems: 'center',
      gap: sp(14),
      paddingHorizontal: sp(14),
      paddingVertical: sp(8),
      borderRadius: radii.m,
      borderWidth: 1,
      borderColor: colours.border,
      backgroundColor: colours.surface,
    },
    icon: {
      width: 40,
      height: 40,
      borderRadius: radii.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colours.accentSoft,
    },
    label: { flexShrink: 1, gap: sp(4) },
    collection: { flexDirection: 'row', alignItems: 'center', gap: sp(12) },
    flex: { flex: 1, gap: sp(4) },
  });
