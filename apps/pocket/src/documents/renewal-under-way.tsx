import {
  can,
  expectedByWords,
  formatDate,
  localToday,
  NO_LONGER_NEEDED_REASON_MAX,
  parseDateInput,
  radii,
  RENEWAL_EXPECTED_QUESTION,
  RENEWAL_STOP_LABEL,
  RENEWAL_UNDER_WAY_LABEL,
  renewalExpectedDefault,
  renewalExpectedProblem,
  renewalOffered,
  type Capabilities,
  type DocumentTypeView,
  type DocumentView,
  type ReminderView,
  type Role,
} from '@fdv/shared';
import { CalendarX } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { isCaregiverPaper } from '../caregivers/rules';
import { wordsFor } from '../errors/words';
import { emit, on } from '../state/events';
import { useFamilyZone } from '../state/family-time';
import { useVault } from '../state/vault';
import { Button, Field, Notice, Text } from '../ui';
import { ConfirmSheet } from '../ui/confirm';
import { feel } from '../ui/feel';
import { Sheet } from '../ui/sheet';
import { sp } from '../ui/space';
import { useStyles, type Palette } from '../ui/theme';

/**
 * Renewal under way (the vault's 0.9.0-dev.105, `features.renewal_under_way`;
 * app 0.28.0), as the web has it (apps/web/src/renewal-under-way.tsx): a
 * paper whose new one has been applied for says Renewing, calmly, instead of
 * Expired or Expiring, until the new one comes. Marked beside its expiry
 * reminder (Needs attention, Home), from its ⋯ and on its page, with the day
 * the new one is expected — three months on unless another is chosen. On
 * that day one reminder asks whether it has arrived: Add the new one, Still
 * waiting (a month on) or Not needed any more, in place of a snooze and
 * Done. Its page says when it is expected and who marked it, with Change the
 * day and Stop. An older vault is shown nothing new.
 */

/** The vault has it at all. */
export const renewalOn = (caps: Capabilities | null | undefined): boolean =>
  caps?.features.renewal_under_way === true;

/**
 * Whoever may change the document, as everywhere on the phone: a teen only
 * their own; never a paper seen only as somebody's caregiver; never a viewer.
 */
export function mayChangeDoc(
  who: { role: Role; member_id: string } | null | undefined,
  doc: Pick<DocumentView, 'owner_member_id'> & { caregiver?: true | undefined },
): boolean {
  if (!who || isCaregiverPaper(doc)) return false;
  return can(who.role, 'document.edit') && (who.role !== 'teen' || doc.owner_member_id === who.member_id);
}

/**
 * Whether its page and its ⋯ offer Renewal under way, as the web's
 * `renewalOfferedHere`: a paper with an Expires date that has run out or is
 * running out, of a kind that expires (never a bill, nor a Will), not under
 * way already, to whoever may change it.
 */
export function renewalOfferedHere(
  doc: Pick<DocumentView, 'type_key' | 'expires' | 'deleted_at' | 'no_longer_needed' | 'renewal_under_way' | 'status'>,
  type: Pick<DocumentTypeView, 'expiry_driver'> | null | undefined,
  mayChange: boolean,
): boolean {
  return (
    mayChange &&
    !doc.renewal_under_way &&
    (doc.status.value === 'expired' || doc.status.value === 'expiring_soon') &&
    renewalOffered(doc, type)
  );
}

/** A reminder that its paper expires: the one Renewal under way goes beside. */
const aboutExpiry = (r: Pick<ReminderView, 'kind' | 'source' | 'renewal'>): boolean =>
  r.renewal !== true && r.kind === 'derived' && (r.source ?? 'expires') === 'expires';

/**
 * Renewal under way beside a reminder (Needs attention, Home), as the web
 * offers it there: a reminder that its paper expires, on a paper that may be
 * marked, for whoever may change it.
 */
export function offeredBeside(
  r: Pick<ReminderView, 'kind' | 'source' | 'renewal'>,
  doc: DocumentView | undefined,
  type: Pick<DocumentTypeView, 'expiry_driver'> | null | undefined,
  mayChange: boolean,
): boolean {
  return aboutExpiry(r) && !!doc && mayChange && !doc.renewal_under_way && renewalOffered(doc, type);
}

/** The expected day's question ("Has the new passport arrived?"), from a vault that has it. */
export const isRenewalQuestion = (caps: Capabilities | null | undefined, r: Pick<ReminderView, 'renewal'>): boolean =>
  renewalOn(caps) && r.renewal === true;

/**
 * Whether the person may answer the expected day's question (Still waiting,
 * Not needed any more), as the web decides it: by the document when it is
 * here; without it (its GET failed), by the role alone for an owner or an
 * adult, as the web does with the reminder's document unknown — the vault
 * decides regardless. A teen, who changes only their own, needs it here.
 */
export function mayAnswer(
  who: { role: Role; member_id: string } | null | undefined,
  doc: DocumentView | undefined,
): boolean {
  if (doc) return mayChangeDoc(who, doc);
  return !!who && who.role !== 'teen' && can(who.role, 'document.edit');
}

/**
 * The documents behind the reminders that may offer something of a renewal
 * (an expiry's, or the expected day's question), and the household's kinds:
 * whose each is and what it is decide what is offered. Asked only of a vault
 * that has it: the kinds once while the screen is up, each document once —
 * a reminder that comes later asks only for its own — and one again only
 * when it is that one that changed on the phone (`documentChanged`).
 */
export function useRenewalContext(reminders: readonly ReminderView[] | null): {
  docs: ReadonlyMap<string, DocumentView>;
  types: readonly DocumentTypeView[];
} {
  const { withToken, caps, offline } = useVault();
  const live = renewalOn(caps);
  const key = live
    ? [...new Set((reminders ?? []).filter((r) => r.renewal === true || aboutExpiry(r)).map((r) => r.document_id))]
        .sort()
        .join(',')
    : '';
  const [docs, setDocs] = useState<ReadonlyMap<string, DocumentView>>(() => new Map());
  const [types, setTypes] = useState<readonly DocumentTypeView[]>([]);
  // What has been asked for, or is on its way: never asked again but when it changes.
  const asked = useRef(new Set<string>());
  const typesAsked = useRef(false);
  const ids = useRef<string[]>([]);
  useEffect(() => {
    ids.current = key ? key.split(',') : [];
  }, [key]);

  const fetchDocs = useCallback(
    (wanted: string[]) => {
      for (const id of wanted) asked.current.add(id);
      withToken((a, token) => Promise.all(wanted.map((id) => a.document(token, id).catch(() => null)))).then(
        (got) => {
          // Not answered: asked again when the reminders next change.
          wanted.forEach((id, i) => {
            if (!got[i]) asked.current.delete(id);
          });
          const answered = got.filter((d): d is DocumentView => d !== null);
          if (answered.length === 0) return;
          setDocs((had) => {
            const next = new Map(had);
            for (const d of answered) next.set(d.id, d);
            return next;
          });
        },
        () => {
          for (const id of wanted) asked.current.delete(id);
        },
      );
    },
    [withToken],
  );

  useEffect(() => {
    if (!key || offline) return;
    if (!typesAsked.current) {
      typesAsked.current = true;
      withToken((a, token) => a.documentTypes(token)).then(
        (r) => setTypes(r.items),
        // Not known: nothing more is offered than an older vault would, until asked again.
        () => {
          typesAsked.current = false;
        },
      );
    }
    const missing = key.split(',').filter((id) => !asked.current.has(id));
    if (missing.length > 0) fetchDocs(missing);
  }, [key, offline, withToken, fetchDocs]);

  // Changed on the phone: that one again, if it is one of these; nothing for any other.
  useEffect(
    () =>
      on('documentChanged', (id) => {
        if (ids.current.includes(id)) fetchDocs([id]);
      }),
    [fetchDocs],
  );
  return { docs, types };
}

/**
 * The sheet's body: "When do you expect the new one?", three months from
 * today on the family's calendar unless another day is written — or, while
 * it is under way, the day it is expected by now. Checked as the vault
 * checks it (`renewalExpectedProblem`) before anything is sent.
 */
export function RenewalBody(props: {
  id: string;
  title: string;
  /** The day it is expected by now, while it is under way. */
  was: string | null;
  onDone: (saved: DocumentView) => void;
  onCancel: () => void;
  onBusy?: (busy: boolean) => void;
}) {
  const styles = useStyles(makeStyles);
  const { t } = useTranslation();
  const { withToken } = useVault();
  const zone = useFamilyZone();
  const today = localToday(zone);
  const [text, setText] = useState(() => formatDate({ date: props.was ?? renewalExpectedDefault(today), precision: 'day' }));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { onBusy } = props;
  const working = useCallback(
    (b: boolean) => {
      setBusy(b);
      onBusy?.(b);
    },
    [onBusy],
  );

  const save = async () => {
    if (busy) return;
    const typed = parseDateInput(text);
    const day = typed && typed.precision === 'day' ? typed.date : '';
    const wrong = renewalExpectedProblem(day, today);
    if (wrong) {
      setProblem(wrong);
      return;
    }
    // The same day again: nothing to change.
    if (props.was === day) {
      props.onCancel();
      return;
    }
    working(true);
    setProblem(null);
    try {
      const saved = await withToken((a, token) => a.markRenewalUnderWay(token, props.id, { expected_on: day }));
      working(false);
      feel('done');
      props.onDone(saved);
    } catch (err) {
      working(false);
      setProblem(wordsFor(err, t));
    }
  };

  return (
    <View style={styles.body} testID="renewal-question">
      <Text variant="screen">{RENEWAL_UNDER_WAY_LABEL}</Text>
      <Text variant="secondary" tone="soft">
        {t('renewing.words', { title: props.title })}
      </Text>
      <Field
        label={RENEWAL_EXPECTED_QUESTION}
        value={text}
        onChangeText={(v) => {
          setText(v);
          setProblem(null);
        }}
        placeholder={formatDate({ date: renewalExpectedDefault(today), precision: 'day' })}
        error={problem}
        testID="renewal-day"
      />
      <Button label={t('renewing.save')} busy={busy} onPress={() => void save()} testID="renewal-save" />
      <Button kind="quiet" label={t('common.cancel')} disabled={busy} onPress={props.onCancel} testID="renewal-cancel" />
    </View>
  );
}

/** The same, in a sheet of its own. Back cancels, unless it is on its way. */
export function RenewalSheet(props: {
  target: { id: string; title: string; was: string | null } | null;
  onDone: (saved: DocumentView) => void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const { target } = props;
  return (
    <Sheet visible={target !== null} onClose={() => (busy ? undefined : props.onCancel())} testID="renewal-sheet">
      {target ? (
        <RenewalBody
          key={target.id}
          id={target.id}
          title={target.title}
          was={target.was}
          onBusy={setBusy}
          onDone={props.onDone}
          onCancel={props.onCancel}
        />
      ) : null}
    </Sheet>
  );
}

/**
 * Not needed any more, from a list (the expected day's question), as its
 * page asks it: why, if the person likes, then Mark as no longer needed.
 */
function UnneededSheet(props: {
  target: { id: string; title: string } | null;
  onDone: (saved: DocumentView) => void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const { target } = props;
  return (
    <Sheet visible={target !== null} onClose={() => (busy ? undefined : props.onCancel())} testID="renewal-unneeded-sheet">
      {/* Asked afresh for each document. */}
      {target ? <UnneededBody key={target.id} target={target} onBusy={setBusy} onDone={props.onDone} onCancel={props.onCancel} /> : null}
    </Sheet>
  );
}

function UnneededBody(props: {
  target: { id: string; title: string };
  onBusy: (busy: boolean) => void;
  onDone: (saved: DocumentView) => void;
  onCancel: () => void;
}) {
  const styles = useStyles(makeStyles);
  const { t } = useTranslation();
  const { withToken } = useVault();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { target, onBusy } = props;
  const working = (b: boolean) => {
    setBusy(b);
    onBusy(b);
  };
  const mark = async () => {
    if (busy) return;
    working(true);
    setProblem(null);
    try {
      const saved = await withToken((a, token) => a.markNoLongerNeeded(token, target.id, { reason: reason.trim() || null }));
      working(false);
      feel('done');
      props.onDone(saved);
    } catch (err) {
      working(false);
      setProblem(wordsFor(err, t));
    }
  };
  return (
    <View style={styles.body} testID="renewal-unneeded-question">
      <Text variant="screen">{t('unneeded.title')}</Text>
      <Text variant="secondary" tone="soft">
        {t('unneeded.words', { title: target.title })}
      </Text>
      <Field
        label={t('unneeded.reason')}
        value={reason}
        onChangeText={setReason}
        maxLength={NO_LONGER_NEEDED_REASON_MAX}
        autoCapitalize="sentences"
        testID="renewal-unneeded-reason"
      />
      {problem ? (
        <Notice tone="warn" testID="renewal-unneeded-problem">
          {problem}
        </Notice>
      ) : null}
      <Button label={t('unneeded.yes')} busy={busy} onPress={() => void mark()} testID="renewal-unneeded-yes" />
      <Button kind="quiet" label={t('common.cancel')} disabled={busy} onPress={props.onCancel} testID="renewal-unneeded-cancel" />
    </View>
  );
}

/**
 * Lists, pages and sheets that show it look again: once. Every screen that
 * listens for `remindersChanged` (Home, the bell) listens for
 * `documentChanged` too, so that alone is said — two would load Home twice.
 */
export function changed(id: string) {
  emit('documentChanged', id);
}

/**
 * What a list of reminders (Needs attention, Home) does about a renewal:
 * Renewal under way beside an expiry, and the expected day's Still waiting
 * and Not needed any more — each said, once done, in `onSaid`'s words; what
 * went wrong in `onProblem`'s. `sheets` is drawn once, anywhere on the screen.
 */
export function useRenewalActions(props: { onSaid: (words: string) => void; onProblem: (words: string) => void }) {
  const { t } = useTranslation();
  const { withToken } = useVault();
  const zone = useFamilyZone();
  const [marking, setMarking] = useState<{ id: string; title: string; was: null } | null>(null);
  const [unneeded, setUnneeded] = useState<{ id: string; title: string } | null>(null);
  // Still waiting on its way, by document: never sent twice for one (each moves the day a month on),
  // and a tap for another is not lost meanwhile. The ref is what guards; the state is what is drawn.
  const inFlight = useRef(new Set<string>());
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(() => new Set());
  const { onSaid, onProblem } = props;

  const stillWaiting = async (id: string, title: string) => {
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    setWaiting(new Set(inFlight.current));
    try {
      const saved = await withToken((a, token) => a.markRenewalUnderWay(token, id, { still_waiting: true }));
      feel('done');
      const by = saved.renewal_under_way?.expected_on;
      onSaid(
        by
          ? t('renewing.waiting', { title, day: formatDate({ date: by, precision: 'day' }) })
          : t('renewing.waitingSoon', { title }),
      );
      changed(id);
    } catch (err) {
      onProblem(wordsFor(err, t));
    } finally {
      inFlight.current.delete(id);
      setWaiting(new Set(inFlight.current));
    }
  };

  const sheets = (
    <>
      <RenewalSheet
        target={marking}
        onCancel={() => setMarking(null)}
        onDone={(saved) => {
          const title = marking?.title ?? '';
          setMarking(null);
          const by = saved.renewal_under_way?.expected_on;
          onSaid(
            by
              ? t('renewing.marked', { title, by: expectedByWords(by, localToday(zone)) })
              : t('renewing.markedSoon', { title }),
          );
          changed(saved.id);
        }}
      />
      <UnneededSheet
        target={unneeded}
        onCancel={() => setUnneeded(null)}
        onDone={(saved) => {
          setUnneeded(null);
          onSaid(t('unneeded.done'));
          changed(saved.id);
        }}
      />
    </>
  );

  return {
    mark: (id: string, title: string) => setMarking({ id, title, was: null }),
    notNeeded: (id: string, title: string) => setUnneeded({ id, title }),
    stillWaiting: (id: string, title: string) => void stillWaiting(id, title),
    /** Whether this document's Still waiting is on its way. */
    isWaiting: (id: string) => waiting.has(id),
    sheets,
  };
}

/**
 * On a document's page, under its status: "Renewing, expected by 3 Mar.",
 * that nobody is reminded and who marked it, with Change the day and Stop —
 * or, for a paper running out that the person may change, the action itself.
 * Stop asks first, as No longer needed does; it is undone by marking it again.
 */
export function RenewalLine(props: {
  doc: DocumentView;
  type: Pick<DocumentTypeView, 'expiry_driver'> | null | undefined;
  mayChange: boolean;
  offline: boolean;
  /** The document as the vault now has it, and what to say of it. */
  onSaved: (saved: DocumentView, said: string) => void;
}) {
  const styles = useStyles(makeStyles);
  const { t } = useTranslation();
  const { withToken, caps } = useVault();
  const zone = useFamilyZone();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { doc } = props;
  const r = doc.renewal_under_way ?? null;
  const offered = renewalOfferedHere(doc, props.type, props.mayChange);
  if (!renewalOn(caps) || doc.deleted_at || (!r && !offered)) return null;
  const acts = props.mayChange && !props.offline;
  if (!r && !acts) return null;
  const today = localToday(zone);
  const title = doc.title ?? t('document.untitled');

  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    setProblem(null);
    try {
      const saved = await withToken((a, token) => a.stopRenewal(token, doc.id));
      setAsking(false);
      feel('done');
      props.onSaved(saved, t('renewing.stopped'));
      changed(doc.id);
    } catch (err) {
      setProblem(wordsFor(err, t));
    } finally {
      setStopping(false);
    }
  };

  return (
    <View style={styles.card} testID="document-renewal">
      {r ? (
        <>
          <Text weight="600" testID="document-renewal-line">
            {t('renewing.line', { by: expectedByWords(r.expected_on, today) })}
          </Text>
          <Text variant="secondary" tone="soft" testID="document-renewal-nobody">
            {r.by_name ? `${t('renewing.nobody')} ${t('renewing.markedBy', { name: r.by_name })}` : t('renewing.nobody')}
          </Text>
        </>
      ) : null}
      {acts ? (
        <View style={styles.row}>
          <Button
            size="small"
            kind="quiet"
            label={r ? t('renewing.change') : RENEWAL_UNDER_WAY_LABEL}
            onPress={() => setOpen(true)}
            testID={r ? 'document-renewal-change' : 'document-renewal-mark'}
          />
          {r ? (
            <Button
              size="small"
              kind="quiet"
              label={RENEWAL_STOP_LABEL}
              onPress={() => {
                setProblem(null);
                setAsking(true);
              }}
              testID="document-renewal-stop"
            />
          ) : null}
        </View>
      ) : null}
      <RenewalSheet
        target={open ? { id: doc.id, title, was: r?.expected_on ?? null } : null}
        onCancel={() => setOpen(false)}
        onDone={(saved) => {
          setOpen(false);
          const by = saved.renewal_under_way?.expected_on;
          const words = by ? expectedByWords(by, today) : '';
          props.onSaved(saved, r ? t('renewing.moved', { by: words }) : t('renewing.markedHere', { by: words }));
          changed(doc.id);
        }}
      />
      <ConfirmSheet
        visible={asking}
        testID="renewal-stop-question"
        icon={CalendarX}
        title={t('renewing.stopTitle')}
        words={t('renewing.stopWords', { title })}
        confirmLabel={RENEWAL_STOP_LABEL}
        busy={stopping}
        problem={problem}
        onConfirm={() => void stop()}
        onCancel={() => setAsking(false)}
        confirmID="renewal-stop-yes"
        cancelID="renewal-stop-cancel"
        problemID="renewal-stop-problem"
      />
    </View>
  );
}

const makeStyles = (colours: Palette) =>
  StyleSheet.create({
    body: { gap: sp(10) },
    card: {
      backgroundColor: colours.surface,
      borderRadius: radii.m,
      borderWidth: 1,
      borderColor: colours.border,
      padding: sp(12),
      gap: sp(6),
    },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: sp(8) },
  });
