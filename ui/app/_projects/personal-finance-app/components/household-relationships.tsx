"use client";

import { format, parseISO } from "date-fns";
import {
  type HouseholdRelationship,
  type HouseholdRelationshipKind,
  HouseholdRelationshipKindSchema,
  type RelationshipChange,
  type SetHouseholdRelationship,
  SetHouseholdRelationshipSchema,
} from "personal-finance-contracts/household-relationships";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatAssetTrackerError, type Household } from "../domain";
import {
  pairKey,
  type RelationshipEdit,
} from "../domain/householdRelationship";
import { selection } from "./tradeoff-fields";

export const householdRelationshipLabels: Record<
  HouseholdRelationshipKind,
  string
> = {
  cohabiting: "Living together as a couple",
  married: "Married",
  "civil-partnership": "Civil partnership",
};

export function changeLabel(change: RelationshipChange) {
  const date = format(
    parseISO(change.when),
    change.when.length === 7 ? "MMMM yyyy" : "d MMM yyyy",
  );
  return `Planned · ${householdRelationshipLabels[change.kind]} · ${date}`;
}

function KindSelect({
  label,
  empty,
  value,
  exclude,
  update,
}: Readonly<{
  label: string;
  empty: string;
  value?: HouseholdRelationshipKind | null;
  exclude?: HouseholdRelationshipKind;
  update: (kind: HouseholdRelationshipKind | null) => void;
}>) {
  return (
    <label className="grid gap-1 text-xs font-medium sm:col-span-2">
      {label}
      <select
        aria-label={label}
        className={selection}
        value={value ?? ""}
        onChange={(e) =>
          update(
            HouseholdRelationshipKindSchema.options.find(
              (k) => k === e.target.value,
            ) ?? null,
          )
        }
      >
        <option value="">{empty}</option>
        {HouseholdRelationshipKindSchema.options
          .filter((k) => k !== exclude)
          .map((k) => (
            <option key={k} value={k}>
              {householdRelationshipLabels[k]}
            </option>
          ))}
      </select>
    </label>
  );
}

function PlannedChange({
  kind,
  change,
  update,
}: Readonly<{
  kind: HouseholdRelationshipKind;
  change?: RelationshipChange | null;
  update: (change: RelationshipChange | null) => void;
}>) {
  return (
    <>
      <KindSelect
        label="Planned change"
        empty="No planned change"
        value={change?.kind}
        exclude={kind}
        update={(next) =>
          update(next ? { kind: next, when: change?.when ?? "" } : null)
        }
      />
      {change && <PlanDate change={change} update={update} />}
    </>
  );
}
function PlanDate({
  change,
  update,
}: Readonly<{
  change: RelationshipChange;
  update: (change: RelationshipChange) => void;
}>) {
  const dateId = useId();
  const [exact, setExact] = useState(change?.when.length === 10);
  const label = exact ? "Planned date" : "Planned month";
  return (
    <>
      <label
        htmlFor={dateId}
        className="grid min-w-0 gap-1 text-xs font-medium"
      >
        {label}
        <Input
          id={dateId}
          aria-label={label}
          type={exact ? "date" : "month"}
          required
          value={change.when}
          onChange={(e) => update({ ...change, when: e.target.value })}
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={exact}
          onChange={(e) => {
            setExact(e.target.checked);
            update({
              ...change,
              when: e.target.checked ? "" : change.when.slice(0, 7),
            });
          }}
        />
        <span>I know the day</span>
      </label>
      <p className="text-xs text-muted-foreground sm:col-span-2">
        Compare this plan in UK tax. Your current relationship stays the same
        until you update it.
      </p>
    </>
  );
}

type Props = Readonly<{
  household: Household;
  localDatasetId?: string;
  onSave: (edit: RelationshipEdit) => Promise<void>;
}>;
type Editor = Readonly<{
  previous?: HouseholdRelationship;
  draft: SetHouseholdRelationship;
}>;
type FieldsProps = Readonly<{
  members: Household["members"];
  editor: Editor;
  update: (value: SetHouseholdRelationship) => void;
}>;
function PeopleFields({ members, editor, update }: FieldsProps) {
  const { draft, previous } = editor;
  return (
    <>
      {" "}
      {(["memberId", "otherMemberId"] as const).map((field) => {
        const first = field === "memberId";
        const label = first ? "First person" : "Second person";
        return (
          <label key={field} className="grid gap-1 text-xs font-medium">
            {label}
            <select
              aria-label={label}
              required
              disabled={!!previous}
              value={draft[field]}
              className={selection}
              onChange={(e) => update({ ...draft, [field]: e.target.value })}
            >
              <option value="">Choose a person</option>
              {members.map(({ id, displayName }) => (
                <option
                  key={id}
                  value={id}
                  disabled={
                    id === (first ? draft.otherMemberId : draft.memberId)
                  }
                >
                  {displayName}
                </option>
              ))}
            </select>
          </label>
        );
      })}
    </>
  );
}

function RelationshipFields({ members, editor, update }: FieldsProps) {
  const { draft, previous } = editor;
  return (
    <>
      {" "}
      <PeopleFields members={members} editor={editor} update={update} />{" "}
      <KindSelect
        label="Relationship"
        value={draft.kind}
        empty={previous ? "Remove relationship" : "Choose a relationship"}
        update={(kind) =>
          update({
            ...draft,
            kind,
            plannedChange:
              kind && kind !== draft.plannedChange?.kind
                ? draft.plannedChange
                : null,
          })
        }
      />
      {draft.kind && (
        <PlannedChange
          kind={draft.kind}
          change={draft.plannedChange}
          update={(plannedChange) => update({ ...draft, plannedChange })}
        />
      )}
    </>
  );
}

function RelationshipForm({
  household,
  editor,
  setEditor,
  saving,
  save,
}: Readonly<{
  household: Household;
  editor: Editor;
  setEditor: (next?: Editor) => void;
  saving: boolean;
  save: () => Promise<void>;
}>) {
  const { valid, duplicate } = validateEdit(household, editor);
  return (
    <form
      className="space-y-2 rounded-md border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !saving) void save();
      }}
    >
      <fieldset disabled={saving} className="grid min-w-0 gap-3 sm:grid-cols-2">
        <RelationshipFields
          members={household.members}
          editor={editor}
          update={(draft) => setEditor({ ...editor, draft })}
        />
      </fieldset>
      {duplicate && (
        <p className="text-sm">Use Edit on the existing relationship.</p>
      )}
      <p className="text-xs text-muted-foreground">
        Close older tabs before saving. Older versions cannot open a workspace
        with saved relationships.
      </p>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving || !valid}>
          {saving ? "Saving…" : "Save relationship"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={saving}
          onClick={() => setEditor()}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function RelationshipList({
  household,
  edit,
  disabled,
}: Readonly<{
  household: Household;
  edit: (r: HouseholdRelationship) => void;
  disabled: boolean;
}>) {
  const names = new Map(household.members.map((m) => [m.id, m.displayName]));
  return household.relationships?.map((r) => {
    const name = `${names.get(r.memberId)} and ${names.get(r.otherMemberId)}`;
    return (
      <div
        key={pairKey(r)}
        className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm"
      >
        <div>
          <p className="font-medium">{name}</p>
          <p className="text-xs text-muted-foreground">
            {householdRelationshipLabels[r.kind]}
          </p>
          {r.plannedChange && (
            <p className="mt-1 text-xs font-medium">
              {changeLabel(r.plannedChange)}
            </p>
          )}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Edit relationship for ${name}`}
          onClick={() => edit(r)}
          disabled={disabled}
        >
          Edit
        </Button>
      </div>
    );
  });
}

function useRelationshipEditor({ onSave, localDatasetId }: Props) {
  const [editor, setEditor] = useState<Editor>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  function edit(previous?: HouseholdRelationship) {
    setMessage(undefined);
    setEditor({
      previous,
      draft: previous ?? { memberId: "", otherMemberId: "", kind: null },
    });
  }
  async function save() {
    if (!editor) return;
    setSaving(true);
    setMessage(undefined);
    try {
      await onSave({
        relationship: editor.draft,
        previous: editor.previous,
        localDatasetId,
      });
      setEditor(undefined);
      setMessage({ text: "Relationship saved.", error: false });
    } catch (e) {
      setMessage({ text: formatAssetTrackerError(e), error: true });
    } finally {
      setSaving(false);
    }
  }
  return { editor, setEditor, save, saving, message, edit };
}

export function HouseholdRelationships(props: Props) {
  const { household } = props;
  const { editor, setEditor, save, saving, message, edit } =
    useRelationshipEditor(props);
  const n = household.members.length;
  const canAdd = (household.relationships?.length ?? 0) < (n * (n - 1)) / 2;
  return (
    <section className="space-y-3" aria-label="Relationships">
      <h3 className="text-sm font-medium">Relationships</h3>
      <p className="text-xs text-muted-foreground">
        {n < 2
          ? "Add a second household member to record a relationship."
          : "Record a relationship to compare two people in UK tax."}
      </p>
      <RelationshipList household={household} edit={edit} disabled={!!editor} />
      {editor && (
        <RelationshipForm
          household={household}
          editor={editor}
          setEditor={setEditor}
          saving={saving}
          save={save}
        />
      )}
      {!editor && canAdd && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => edit()}
        >
          Add relationship
        </Button>
      )}
      {message && (
        <p
          role={message.error ? "alert" : "status"}
          className={
            message.error
              ? "text-sm text-destructive"
              : "text-sm text-muted-foreground"
          }
        >
          {message.text}
        </p>
      )}
    </section>
  );
}

function validateEdit(household: Household, { draft, previous }: Editor) {
  const duplicate =
    !previous &&
    household.relationships?.some((r) => pairKey(r) === pairKey(draft));
  const valid =
    !duplicate &&
    (previous || draft.kind) &&
    draft.memberId !== draft.otherMemberId &&
    SetHouseholdRelationshipSchema.safeParse(draft).success;
  return { valid, duplicate };
}
