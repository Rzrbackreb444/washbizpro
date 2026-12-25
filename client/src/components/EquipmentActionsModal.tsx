import { useState, useRef, useEffect } from "react";
import { useMutation } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Stethoscope, Camera, Loader2, Upload, AlertCircle, CheckCircle2,
  Sparkles, DollarSign, Clock, Wrench,
} from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

interface EquipmentRow {
  id: string;
  brand: string;
  model?: string | null;
  machineType: string;
  capacity?: string | null;
  serialNumber?: string | null;
  purchaseDate?: string | null;
  purchasePrice?: number | null;
  condition?: string | null;
  notes?: string | null;
}

interface Props {
  equipment: EquipmentRow | null;
  propertyId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: "diagnose" | "appraise";
}

interface DiagnoseResult {
  success: boolean;
  knowledge?: {
    summary?: string;
    causes?: string[];
    fixes?: string[];
    parts?: string[];
    estimatedCost?: string;
    timeEstimate?: string;
    safety?: string[];
  };
  cached?: boolean;
  error?: string;
  upgradeRequired?: boolean;
  upgradeUrl?: string;
}

interface AppraiseResult {
  success: boolean;
  data?: {
    brand?: string;
    model?: string;
    estimatedCurrentValue?: number;
    estimatedRange?: { low: number; high: number };
    confidence?: string;
    rationale?: string;
    conditionAssessment?: string;
    recommendedAction?: string;
  };
  error?: string;
}

function ageYears(purchaseDate?: string | null) {
  if (!purchaseDate) return null;
  return Math.round(((Date.now() - new Date(purchaseDate).getTime()) / (365.25 * 24 * 60 * 60 * 1000)) * 10) / 10;
}

export function EquipmentActionsModal({ equipment, propertyId, open, onOpenChange, initialTab = "diagnose" }: Props) {
  const { toast } = useToast();
  const [tab, setTab] = useState<"diagnose" | "appraise">(initialTab);
  const [errorCode, setErrorCode] = useState("");
  const [symptom, setSymptom] = useState("");
  const [diagnoseResult, setDiagnoseResult] = useState<DiagnoseResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [appraiseResult, setAppraiseResult] = useState<AppraiseResult | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setErrorCode("");
      setSymptom("");
      setDiagnoseResult(null);
      setImageFile(null);
      setPreviewUrl(null);
      setAppraiseResult(null);
    }
  }, [open, initialTab, equipment?.id]);

  const diagnoseMutation = useMutation({
    mutationFn: async () => {
      if (!equipment) throw new Error("No equipment selected");
      const query = symptom.trim() || `Diagnose ${equipment.brand} ${equipment.model || ""} ${equipment.machineType}`.trim();
      const res = await apiRequest("POST", "/api/service-guy/smart-diagnose", {
        query,
        manufacturer: equipment.brand,
        machineType: equipment.machineType,
        ...(errorCode.trim() ? { errorCode: errorCode.trim() } : {}),
      });
      return (await res.json()) as DiagnoseResult;
    },
    onSuccess: (data) => {
      setDiagnoseResult(data);
      if (!data.success && data.upgradeRequired) {
        toast({
          title: "Pro feature",
          description: data.error || "Upgrade to Pro for unlimited diagnoses",
          variant: "destructive",
        });
      } else if (!data.success) {
        toast({ title: "Diagnose failed", description: data.error || "Try again", variant: "destructive" });
      }
    },
    onError: (e: any) => {
      toast({ title: "Diagnose failed", description: e.message || "Try again", variant: "destructive" });
    },
  });

  const appraiseMutation = useMutation({
    mutationFn: async () => {
      if (!equipment) throw new Error("No equipment selected");
      if (!imageFile) throw new Error("Upload a photo first");
      const fd = new FormData();
      fd.append("image", imageFile);
      fd.append("brandHint", equipment.brand);
      const py = equipment.purchaseDate ? new Date(equipment.purchaseDate).getFullYear() : null;
      if (py) fd.append("purchaseYear", String(py));
      const res = await fetch("/api/ai/appraise-equipment", {
        method: "POST",
        body: fd,
        credentials: "include",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Appraisal failed");
      return json as AppraiseResult;
    },
    onSuccess: (data) => {
      setAppraiseResult(data);
      if (!data.success) {
        toast({ title: "Appraisal failed", description: data.error || "Try again", variant: "destructive" });
      }
    },
    onError: (e: any) => {
      toast({ title: "Appraisal failed", description: e.message || "Try again", variant: "destructive" });
    },
  });

  const logAsRepairMutation = useMutation({
    mutationFn: async () => {
      if (!equipment || !diagnoseResult?.knowledge) throw new Error("Nothing to log");
      const k = diagnoseResult.knowledge;
      const stamp = new Date().toLocaleDateString();
      const titleBase = errorCode.trim() ? `${errorCode.trim()} — ` : "";
      const title = `${titleBase}${k.summary ? k.summary.slice(0, 90) : "Service Guy diagnosis"}`;
      const sections: string[] = [];
      if (symptom.trim()) sections.push(`Symptom: ${symptom.trim()}`);
      if (k.causes?.length) sections.push(`Likely causes:\n- ${k.causes.join("\n- ")}`);
      if (k.fixes?.length) sections.push(`Fixes applied:\n- ${k.fixes.join("\n- ")}`);
      if (k.estimatedCost) sections.push(`Est. cost: ${k.estimatedCost}`);
      if (k.timeEstimate) sections.push(`Est. time: ${k.timeEstimate}`);
      sections.push(`Logged from Service Guy diagnosis on ${stamp}`);
      const description = sections.join("\n\n");
      const partNumbers = k.parts?.length ? k.parts : undefined;
      const costMatch = k.estimatedCost?.match(/\$?\s*([\d,]+)/);
      const cost = costMatch ? parseInt(costMatch[1].replace(/,/g, ""), 10) : undefined;
      const res = await apiRequest("POST", `/api/my-laundromat/equipment/${equipment.id}/maintenance`, {
        logType: "repair",
        title,
        description,
        ...(partNumbers ? { partNumbers } : {}),
        ...(Number.isFinite(cost) ? { cost } : {}),
      });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-laundromat/properties", propertyId, "equipment"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-laundromat/equipment", equipment?.id, "maintenance"] });
      toast({ title: "Logged as repair", description: "Diagnosis saved to maintenance history" });
    },
    onError: (e: any) => toast({ title: "Log failed", description: e.message, variant: "destructive" }),
  });

  const saveAppraisalMutation = useMutation({
    mutationFn: async () => {
      if (!equipment || !appraiseResult?.data) throw new Error("Nothing to save");
      const a = appraiseResult.data;
      const stamp = new Date().toLocaleDateString();
      const valLine = a.estimatedCurrentValue
        ? `Vault ${stamp}: est. value $${a.estimatedCurrentValue.toLocaleString()}${a.estimatedRange ? ` (range $${a.estimatedRange.low.toLocaleString()}–$${a.estimatedRange.high.toLocaleString()})` : ""}`
        : `Vault ${stamp}: appraisal completed`;
      const conditionLine = a.conditionAssessment ? `Condition: ${a.conditionAssessment}` : "";
      const appended = [equipment.notes || "", valLine, conditionLine].filter(Boolean).join("\n");
      const body: Record<string, any> = { notes: appended };
      if (a.estimatedCurrentValue != null && Number.isFinite(a.estimatedCurrentValue)) {
        body.currentValue = String(Math.round(a.estimatedCurrentValue));
        body.lastValueUpdate = new Date().toISOString();
      }
      const res = await apiRequest("PATCH", `/api/my-laundromat/equipment/${equipment.id}`, body);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-laundromat/properties", propertyId, "equipment"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-laundromat/properties", propertyId, "valuation"] });
      const moved = appraiseResult?.data?.estimatedCurrentValue != null;
      toast({
        title: moved ? "Saved — asset valuation updated" : "Appraisal saved to machine notes",
        description: moved ? "Your asset-based valuation now reflects this machine's appraised value." : undefined,
      });
    },
    onError: (e: any) => toast({ title: "Save failed", description: e.message, variant: "destructive" }),
  });

  if (!equipment) return null;
  const age = ageYears(equipment.purchaseDate);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto bg-[#1d3f63] border-white/10 text-white">
        <DialogHeader>
          <DialogTitle className="text-white flex items-center gap-2">
            <Wrench className="h-4 w-4 text-[#17b3a6]" />
            {equipment.brand} {equipment.model || ""}
          </DialogTitle>
          <DialogDescription className="text-white/50 flex items-center gap-3 flex-wrap">
            <span>{equipment.machineType}</span>
            {equipment.capacity && <span>· {equipment.capacity}</span>}
            {age != null && <span>· {age} yrs old</span>}
            {equipment.serialNumber && <span>· SN {equipment.serialNumber}</span>}
          </DialogDescription>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as "diagnose" | "appraise")} className="mt-2">
          <TabsList className="bg-white/[0.04] border border-white/10">
            <TabsTrigger value="diagnose" data-testid="tab-diagnose">
              <Stethoscope className="h-3 w-3 mr-1" /> Diagnose
            </TabsTrigger>
            <TabsTrigger value="appraise" data-testid="tab-appraise">
              <Camera className="h-3 w-3 mr-1" /> Appraise
            </TabsTrigger>
          </TabsList>

          <TabsContent value="diagnose" className="space-y-3 mt-4">
            <div className="bg-white/[0.03] rounded-lg p-3 border border-white/[0.06] text-xs text-white/60">
              <Sparkles className="h-3 w-3 text-[#17b3a6] inline mr-1" />
              Pre-loaded with this machine's brand, type, and age. Add an error code or symptom for a focused diagnosis.
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="errorCode" className="text-xs text-white/60">Error code (optional)</Label>
                <Input
                  id="errorCode"
                  placeholder="e.g. E-21, F02"
                  value={errorCode}
                  onChange={(e) => setErrorCode(e.target.value)}
                  className="bg-white/[0.04] border-white/10 text-white"
                  data-testid="input-error-code"
                />
              </div>
              <div className="flex items-end">
                <Button
                  onClick={() => diagnoseMutation.mutate()}
                  disabled={diagnoseMutation.isPending}
                  style={{ backgroundColor: "#17b3a6", color: "#ffffff" }}
                  className="w-full"
                  data-testid="button-run-diagnose"
                >
                  {diagnoseMutation.isPending ? (
                    <><Loader2 className="h-3 w-3 mr-1 animate-spin" /> Diagnosing…</>
                  ) : (
                    <><Stethoscope className="h-3 w-3 mr-1" /> Run Diagnosis</>
                  )}
                </Button>
              </div>
            </div>
            <div>
              <Label htmlFor="symptom" className="text-xs text-white/60">Symptom (optional)</Label>
              <Textarea
                id="symptom"
                placeholder="e.g. drum not spinning, water leaking from door, no heat in dryer"
                value={symptom}
                onChange={(e) => setSymptom(e.target.value)}
                className="bg-white/[0.04] border-white/10 text-white resize-none"
                rows={2}
                data-testid="input-symptom"
              />
            </div>

            {diagnoseResult?.knowledge && (
              <div className="bg-white/[0.03] rounded-lg p-4 border border-white/[0.06] space-y-3" data-testid="diagnose-result">
                {diagnoseResult.cached && (
                  <Badge className="no-default-hover-elevate no-default-active-elevate text-[10px] border-0 bg-[#17b3a6]/15 text-[#17b3a6]">
                    Cached · free lookup
                  </Badge>
                )}
                {diagnoseResult.knowledge.summary && (
                  <p className="text-sm text-white/80">{diagnoseResult.knowledge.summary}</p>
                )}
                {!!diagnoseResult.knowledge.causes?.length && (
                  <div>
                    <p className="text-xs font-bold text-white/40 uppercase tracking-wider mb-1">Likely causes</p>
                    <ul className="text-xs text-white/70 list-disc pl-4 space-y-0.5">
                      {diagnoseResult.knowledge.causes.map((c, i) => <li key={i}>{c}</li>)}
                    </ul>
                  </div>
                )}
                {!!diagnoseResult.knowledge.fixes?.length && (
                  <div>
                    <p className="text-xs font-bold text-white/40 uppercase tracking-wider mb-1">Fixes</p>
                    <ul className="text-xs text-white/70 list-disc pl-4 space-y-0.5">
                      {diagnoseResult.knowledge.fixes.map((f, i) => <li key={i}>{f}</li>)}
                    </ul>
                  </div>
                )}
                {!!diagnoseResult.knowledge.parts?.length && (
                  <div>
                    <p className="text-xs font-bold text-white/40 uppercase tracking-wider mb-1">Parts</p>
                    <p className="text-xs text-white/70">{diagnoseResult.knowledge.parts.join(", ")}</p>
                  </div>
                )}
                <div className="flex items-center gap-3 text-xs text-white/50 flex-wrap">
                  {diagnoseResult.knowledge.estimatedCost && (
                    <span className="inline-flex items-center gap-1"><DollarSign className="h-3 w-3" /> {diagnoseResult.knowledge.estimatedCost}</span>
                  )}
                  {diagnoseResult.knowledge.timeEstimate && (
                    <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> {diagnoseResult.knowledge.timeEstimate}</span>
                  )}
                </div>
                {!!diagnoseResult.knowledge.safety?.length && (
                  <div className="bg-amber-500/[0.06] border border-amber-500/15 rounded p-2">
                    <p className="text-xs font-bold text-amber-300 uppercase tracking-wider mb-1 inline-flex items-center gap-1"><AlertCircle className="h-3 w-3" /> Safety</p>
                    <ul className="text-xs text-amber-100/80 list-disc pl-4">
                      {diagnoseResult.knowledge.safety.map((s, i) => <li key={i}>{s}</li>)}
                    </ul>
                  </div>
                )}
                {logAsRepairMutation.isSuccess ? (
                  <div className="flex items-center justify-center gap-2 text-xs text-emerald-300 bg-emerald-500/[0.08] border border-emerald-500/20 rounded p-2" data-testid="text-log-success">
                    <CheckCircle2 className="h-3 w-3" /> Logged to maintenance history
                  </div>
                ) : (
                  <Button
                    onClick={() => logAsRepairMutation.mutate()}
                    disabled={logAsRepairMutation.isPending}
                    variant="outline"
                    className="w-full border-[#17b3a6]/30 text-[#17b3a6]"
                    data-testid="button-log-as-repair"
                  >
                    {logAsRepairMutation.isPending ? (
                      <><Loader2 className="h-3 w-3 mr-1 animate-spin" /> Logging…</>
                    ) : (
                      <><Wrench className="h-3 w-3 mr-1" /> Log as repair in maintenance history</>
                    )}
                  </Button>
                )}
              </div>
            )}

            {diagnoseResult && !diagnoseResult.success && diagnoseResult.upgradeRequired && (
              <div className="bg-[#17b3a6]/10 border border-[#17b3a6]/30 rounded-lg p-3 text-xs text-white/80">
                {diagnoseResult.error}
                {diagnoseResult.upgradeUrl && (
                  <a href={diagnoseResult.upgradeUrl} className="ml-2 underline text-[#17b3a6]">Upgrade</a>
                )}
              </div>
            )}
          </TabsContent>

          <TabsContent value="appraise" className="space-y-3 mt-4">
            <div className="bg-white/[0.03] rounded-lg p-3 border border-white/[0.06] text-xs text-white/60">
              <Sparkles className="h-3 w-3 text-[#17b3a6] inline mr-1" />
              Upload a photo of the machine. We'll use the brand and purchase year already on file to estimate current market value.
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setImageFile(f);
                  setPreviewUrl(URL.createObjectURL(f));
                  setAppraiseResult(null);
                }
              }}
              data-testid="input-appraise-file"
            />

            {!previewUrl ? (
              <Button
                variant="outline"
                onClick={() => fileInputRef.current?.click()}
                className="w-full border-dashed border-white/15 text-white/60 h-24"
                data-testid="button-upload-photo"
              >
                <Upload className="h-4 w-4 mr-2" /> Upload machine photo
              </Button>
            ) : (
              <div className="space-y-2">
                <img src={previewUrl} alt="Machine preview" className="w-full max-h-64 object-contain rounded-lg border border-white/[0.06]" data-testid="img-appraise-preview" />
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} className="border-white/10 text-white/60" data-testid="button-replace-photo">
                    Replace
                  </Button>
                  <Button
                    onClick={() => appraiseMutation.mutate()}
                    disabled={appraiseMutation.isPending}
                    style={{ backgroundColor: "#17b3a6", color: "#ffffff" }}
                    className="flex-1"
                    data-testid="button-run-appraise"
                  >
                    {appraiseMutation.isPending ? (
                      <><Loader2 className="h-3 w-3 mr-1 animate-spin" /> Appraising…</>
                    ) : (
                      <><Camera className="h-3 w-3 mr-1" /> Run Appraisal</>
                    )}
                  </Button>
                </div>
              </div>
            )}

            {appraiseResult?.data && (
              <div className="bg-white/[0.03] rounded-lg p-4 border border-white/[0.06] space-y-3" data-testid="appraise-result">
                <div className="flex items-baseline justify-between">
                  <p className="text-xs font-bold text-white/40 uppercase tracking-wider">Estimated Current Value</p>
                  {appraiseResult.data.confidence && (
                    <Badge className="no-default-hover-elevate no-default-active-elevate text-[10px] border-0 bg-[#17b3a6]/15 text-[#17b3a6]">
                      {appraiseResult.data.confidence} confidence
                    </Badge>
                  )}
                </div>
                {appraiseResult.data.estimatedCurrentValue != null && (
                  <p className="text-3xl font-bold text-[#17b3a6]">${appraiseResult.data.estimatedCurrentValue.toLocaleString()}</p>
                )}
                {appraiseResult.data.estimatedRange && (
                  <p className="text-xs text-white/50">
                    Range: ${appraiseResult.data.estimatedRange.low.toLocaleString()} – ${appraiseResult.data.estimatedRange.high.toLocaleString()}
                  </p>
                )}
                {appraiseResult.data.conditionAssessment && (
                  <div>
                    <p className="text-xs font-bold text-white/40 uppercase tracking-wider mb-1">Condition</p>
                    <p className="text-xs text-white/70">{appraiseResult.data.conditionAssessment}</p>
                  </div>
                )}
                {appraiseResult.data.rationale && (
                  <div>
                    <p className="text-xs font-bold text-white/40 uppercase tracking-wider mb-1">Rationale</p>
                    <p className="text-xs text-white/70">{appraiseResult.data.rationale}</p>
                  </div>
                )}
                {appraiseResult.data.recommendedAction && (
                  <div className="bg-[#17b3a6]/[0.06] border border-[#17b3a6]/15 rounded p-2">
                    <p className="text-xs text-[#17b3a6]">{appraiseResult.data.recommendedAction}</p>
                  </div>
                )}
                <Button
                  onClick={() => saveAppraisalMutation.mutate()}
                  disabled={saveAppraisalMutation.isPending}
                  variant="outline"
                  className="w-full border-[#17b3a6]/30 text-[#17b3a6]"
                  data-testid="button-save-appraisal"
                >
                  {saveAppraisalMutation.isPending ? (
                    <><Loader2 className="h-3 w-3 mr-1 animate-spin" /> Saving…</>
                  ) : (
                    <><CheckCircle2 className="h-3 w-3 mr-1" /> Save to machine notes</>
                  )}
                </Button>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
