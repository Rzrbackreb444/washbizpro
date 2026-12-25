import { useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import AppHeader from "@/components/AppHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Wrench, Plus, Stethoscope, Camera, ClipboardList } from "lucide-react";
import { EquipmentActionsModal } from "@/components/EquipmentActionsModal";
import { SquareConnectionPanel } from "@/components/SquareConnectionPanel";

interface EquipmentRow {
  id: string;
  brand: string;
  model?: string | null;
  machineType: string;
  machineNumber?: string;
  machineName?: string | null;
  capacity?: string | null;
  serialNumber?: string | null;
  purchaseDate?: string | null;
  purchasePrice?: number | null;
  condition?: string | null;
  notes?: string | null;
  currentValue?: number | null;
  status?: string;
}

interface MaintenanceLog {
  id: string;
  logType: string;
  title: string;
  description?: string | null;
  cost?: number | null;
  createdAt: string;
}

const EMPTY_FORM = {
  machineNumber: "",
  machineName: "",
  brand: "",
  model: "",
  machineType: "washer",
  capacity: "",
  serialNumber: "",
  purchaseDate: "",
  purchasePrice: "",
  condition: "",
  notes: "",
};

export default function Equipment() {
  const { toast } = useToast();
  const [selectedStoreId, setSelectedStoreId] = useState<string>("");
  const [modalEquipment, setModalEquipment] = useState<EquipmentRow | null>(null);
  const [modalTab, setModalTab] = useState<"diagnose" | "appraise">("diagnose");
  const [modalOpen, setModalOpen] = useState(false);
  const [historyFor, setHistoryFor] = useState<EquipmentRow | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);

  const { data: stores } = useQuery<any[]>({ queryKey: ["/api/stores"] });
  const storeId = useMemo(() => {
    if (selectedStoreId) return selectedStoreId;
    return Array.isArray(stores) && stores.length ? stores[0].id : "";
  }, [selectedStoreId, stores]);

  const {
    data: equipment,
    isLoading: equipmentLoading,
    isError: equipmentError,
  } = useQuery<EquipmentRow[]>({
    queryKey: ["/api/my-laundromat/properties", storeId, "equipment"],
    enabled: !!storeId,
  });

  const { data: history } = useQuery<MaintenanceLog[]>({
    queryKey: ["/api/my-laundromat/equipment", historyFor?.id, "maintenance"],
    enabled: !!historyFor,
  });

  const addMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/my-laundromat/properties/${storeId}/equipment`, {
        machineNumber: form.machineNumber || undefined,
        machineName: form.machineName || undefined,
        brand: form.brand || undefined,
        model: form.model || undefined,
        machineType: form.machineType,
        capacity: form.capacity || undefined,
        serialNumber: form.serialNumber || undefined,
        purchaseDate: form.purchaseDate || undefined,
        purchasePrice: form.purchasePrice || undefined,
        condition: form.condition || undefined,
        notes: form.notes || undefined,
      });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Equipment added" });
      setForm(EMPTY_FORM);
      setShowAdd(false);
      queryClient.invalidateQueries({
        queryKey: ["/api/my-laundromat/properties", storeId, "equipment"],
      });
    },
    onError: (e: any) => toast({ title: "Could not add equipment", description: e.message, variant: "destructive" }),
  });

  function openModal(row: EquipmentRow, tab: "diagnose" | "appraise") {
    setModalEquipment(row);
    setModalTab(tab);
    setModalOpen(true);
  }

  const set = (k: keyof typeof EMPTY_FORM) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="min-h-screen bg-background">
      <AppHeader surface="equipment" />
      <main className="max-w-[1200px] mx-auto px-4 py-6 space-y-8">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Wrench className="h-6 w-6 text-accent" /> Equipment
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Your machines, their service history, AI diagnosis and photo appraisals — plus Square revenue sync.
            </p>
          </div>
          {Array.isArray(stores) && stores.length > 1 && (
            <Select value={storeId} onValueChange={setSelectedStoreId}>
              <SelectTrigger className="w-[240px]" data-testid="select-equipment-store">
                <SelectValue placeholder="Choose a store" />
              </SelectTrigger>
              <SelectContent>
                {stores.map((s: any) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>

        {!storeId && (
          <div className="rounded-xl border p-6 text-sm text-muted-foreground" data-testid="equipment-no-store">
            No store yet — finish onboarding first and your equipment will live here.
          </div>
        )}

        {storeId && (
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">Machines</h2>
              <Button
                onClick={() => setShowAdd((v) => !v)}
                className="bg-accent hover:bg-accent/90 text-accent-foreground"
                data-testid="button-add-equipment"
              >
                <Plus className="h-4 w-4 mr-1.5" /> Add machine
              </Button>
            </div>

            {showAdd && (
              <form
                className="rounded-xl border p-4 grid grid-cols-2 md:grid-cols-3 gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  addMutation.mutate();
                }}
              >
                <div>
                  <Label className="text-xs">Machine # (e.g. W-1)</Label>
                  <Input value={form.machineNumber} onChange={set("machineNumber")} data-testid="input-equipment-number" />
                </div>
                <div>
                  <Label className="text-xs">Name</Label>
                  <Input value={form.machineName} onChange={set("machineName")} data-testid="input-equipment-name" />
                </div>
                <div>
                  <Label className="text-xs">Type</Label>
                  <Select value={form.machineType} onValueChange={(v) => setForm((f) => ({ ...f, machineType: v }))}>
                    <SelectTrigger data-testid="select-equipment-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="washer">Washer</SelectItem>
                      <SelectItem value="dryer">Dryer</SelectItem>
                      <SelectItem value="combo">Combo</SelectItem>
                      <SelectItem value="folder">Folder</SelectItem>
                      <SelectItem value="press">Press</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs">Brand</Label>
                  <Input value={form.brand} onChange={set("brand")} placeholder="Speed Queen" data-testid="input-equipment-brand" />
                </div>
                <div>
                  <Label className="text-xs">Model</Label>
                  <Input value={form.model} onChange={set("model")} data-testid="input-equipment-model" />
                </div>
                <div>
                  <Label className="text-xs">Capacity (lb)</Label>
                  <Input value={form.capacity} onChange={set("capacity")} inputMode="decimal" data-testid="input-equipment-capacity" />
                </div>
                <div>
                  <Label className="text-xs">Serial number</Label>
                  <Input value={form.serialNumber} onChange={set("serialNumber")} data-testid="input-equipment-serial" />
                </div>
                <div>
                  <Label className="text-xs">Purchase date</Label>
                  <Input type="date" value={form.purchaseDate} onChange={set("purchaseDate")} data-testid="input-equipment-purchase-date" />
                </div>
                <div>
                  <Label className="text-xs">Purchase price ($)</Label>
                  <Input value={form.purchasePrice} onChange={set("purchasePrice")} inputMode="decimal" data-testid="input-equipment-purchase-price" />
                </div>
                <div className="col-span-2 md:col-span-3">
                  <Label className="text-xs">Notes</Label>
                  <Textarea value={form.notes} onChange={set("notes")} rows={2} data-testid="input-equipment-notes" />
                </div>
                <div className="col-span-2 md:col-span-3 flex justify-end">
                  <Button type="submit" disabled={addMutation.isPending} className="bg-secondary hover:bg-secondary text-white" data-testid="button-save-equipment">
                    Save machine
                  </Button>
                </div>
              </form>
            )}

            {equipmentLoading && <p className="text-sm text-muted-foreground">Loading machines…</p>}
            {equipmentError && (
              <p className="text-sm text-destructive" data-testid="equipment-load-error">
                Machines couldn't be loaded — try refreshing.
              </p>
            )}
            {!equipmentLoading && !equipmentError && equipment && equipment.length === 0 && (
              <div className="rounded-xl border p-6 text-sm text-muted-foreground" data-testid="equipment-empty">
                No machines on file for this store yet. Add your first one above — then you can diagnose faults and appraise it from a photo.
              </div>
            )}

            <div className="grid gap-3">
              {(equipment || []).map((row) => (
                <div key={row.id} className="rounded-xl border p-4 flex flex-wrap items-center gap-3" data-testid={`equipment-row-${row.id}`}>
                  <div className="min-w-[220px] flex-1">
                    <div className="font-semibold">
                      {row.machineNumber ? `${row.machineNumber} · ` : ""}
                      {row.brand} {row.model || ""}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {row.machineType}
                      {row.capacity ? ` · ${row.capacity} lb` : ""}
                      {row.serialNumber ? ` · SN ${row.serialNumber}` : ""}
                      {row.currentValue != null ? ` · valued $${row.currentValue.toLocaleString()}` : ""}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => openModal(row, "diagnose")} data-testid={`button-diagnose-${row.id}`}>
                      <Stethoscope className="h-3.5 w-3.5 mr-1.5" /> Diagnose
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => openModal(row, "appraise")} data-testid={`button-appraise-${row.id}`}>
                      <Camera className="h-3.5 w-3.5 mr-1.5" /> Appraise
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setHistoryFor(historyFor?.id === row.id ? null : row)}
                      data-testid={`button-history-${row.id}`}
                    >
                      <ClipboardList className="h-3.5 w-3.5 mr-1.5" /> History
                    </Button>
                  </div>
                  {historyFor?.id === row.id && (
                    <div className="w-full border-t pt-3 space-y-2" data-testid={`maintenance-history-${row.id}`}>
                      {!history && <p className="text-xs text-muted-foreground">Loading history…</p>}
                      {history && history.length === 0 && (
                        <p className="text-xs text-muted-foreground">No maintenance logged yet — run a diagnosis and log it as a repair to start the record.</p>
                      )}
                      {(history || []).map((log) => (
                        <div key={log.id} className="text-xs">
                          <span className="font-medium">{log.title}</span>
                          <span className="text-muted-foreground">
                            {" "}· {new Date(log.createdAt).toLocaleDateString()}
                            {log.cost != null ? ` · $${log.cost.toLocaleString()}` : ""}
                          </span>
                          {log.description && <p className="text-muted-foreground whitespace-pre-wrap mt-0.5">{log.description}</p>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Integrations</h2>
          <div className="rounded-xl bg-secondary p-3 sm:p-4">
            <SquareConnectionPanel laundromatId={storeId || undefined} />
          </div>
        </section>
      </main>

      <EquipmentActionsModal
        equipment={modalEquipment as any}
        propertyId={storeId}
        open={modalOpen}
        onOpenChange={setModalOpen}
        initialTab={modalTab}
      />
    </div>
  );
}
