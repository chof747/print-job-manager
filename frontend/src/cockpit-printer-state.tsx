import { useId, useState } from "react";

import type { PrinterStateResponse } from "./generated/scheduling/models/PrinterStateResponse";
import { SetupDialog } from "./operator-setup";
import { Button, FormField } from "./ui";
import { useCockpitPrinterState } from "./use-cockpit-printers";

const inputClass = "w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400";

export function CockpitPrinterState({ apiBaseUrl, printerId, onSaved }: { apiBaseUrl: string; printerId: string; onSaved: () => void }) {
  const validationId = useId();
  const { state, save: saveState } = useCockpitPrinterState(apiBaseUrl, printerId);
  const [editing, setEditing] = useState(false);
  const [availability, setAvailability] = useState<PrinterStateResponse["availability"]>("unknown");
  const [materialType, setMaterialType] = useState("");
  const [color, setColor] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [missingField, setMissingField] = useState<"materialType" | "color" | null>(null);

  function edit() {
    if (!state.data) return;
    setAvailability(state.data.availability);
    setMaterialType(state.data.loadedMaterial?.materialType ?? "");
    setColor(state.data.loadedMaterial?.color ?? "");
    setError("");
    setMissingField(null);
    setEditing(true);
  }

  async function save() {
    if (!!materialType.trim() !== !!color.trim()) {
      setMissingField(materialType.trim() ? "color" : "materialType");
      return;
    }
    setMissingField(null);
    setSaving(true);
    setError("");
    try {
      await saveState.mutateAsync({ availability, loadedMaterial: materialType.trim() ? { materialType: materialType.trim(), color: color.trim() } : null });
      onSaved();
      setEditing(false);
    } catch {
      setError("Unable to save printer state. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return <>
    {state.data && <div className="mt-2 text-sm">
      <p>Availability: {state.data.availability} ({state.data.source})</p>
      <p>Loaded material: {state.data.loadedMaterial ? `${state.data.loadedMaterial.materialType} · ${state.data.loadedMaterial.color}` : "None"}</p>
      <Button type="button" variant="secondary" onClick={edit}>Edit printer state</Button>
    </div>}
    {state.isError && <p role="alert">Unable to load printer state.</p>}
    {editing && <SetupDialog title={`Edit printer state: ${printerId}`} onClose={() => { if (!saving) setEditing(false); }}>
      <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <FormField label="Availability"><select className={inputClass} value={availability} onChange={(event) => setAvailability(event.target.value as PrinterStateResponse["availability"])}><option value="unknown">Unknown</option><option value="available">Available</option><option value="unavailable">Unavailable</option></select></FormField>
        <FormField label="Material type"><input className={inputClass} value={materialType} onChange={(event) => setMaterialType(event.target.value)} aria-invalid={missingField === "materialType" || undefined} aria-describedby={missingField === "materialType" ? validationId : undefined} />{missingField === "materialType" && <span id={validationId} className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">Enter a material type, or leave both fields blank.</span>}</FormField>
        <FormField label="Color"><input className={inputClass} value={color} onChange={(event) => setColor(event.target.value)} aria-invalid={missingField === "color" || undefined} aria-describedby={missingField === "color" ? validationId : undefined} />{missingField === "color" && <span id={validationId} className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">Enter a color, or leave both fields blank.</span>}</FormField>
        <Button type="submit" disabled={saving}>Save</Button>
      </form>
      {error && <SetupDialog title="Printer state save failed" onClose={() => setError("")}>
        <p role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>
      </SetupDialog>}
    </SetupDialog>}
  </>;
}
