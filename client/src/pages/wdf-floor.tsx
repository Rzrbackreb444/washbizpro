import { useEffect, useRef, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import AppHeader from "@/components/AppHeader";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  Columns3,
  Scale,
  Printer,
  ShieldAlert,
  Calculator,
  TrendingUp,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";

const STAGE_LABELS: Record<string, string> = {
  todo: "1. To Do",
  sort: "2. Sort",
  wash: "3. Wash",
  dry: "4. Dry",
  fold: "5. Fold",
  done: "6. Done",
  picked_up: "7. Picked Up",
};

const STAGE_ORDER = ["todo", "sort", "wash", "dry", "fold", "done", "picked_up"];

function fmt(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n || 0);
}

export default function WdfFloorPage() {
  const { toast } = useToast();
  const [printTag, setPrintTag] = useState<any>(null);

  // WebSerial USB Scale State
  const [grossWeight, setGrossWeight] = useState("");
  const [tareWeight, setTareWeight] = useState("0.45");
  const [serialConnected, setSerialConnected] = useState(false);

  // Exit Readiness Inputs
  const [selfServeMo, setSelfServeMo] = useState("18500");
  const [rentMo, setRentMo] = useState("4500");
  const [utilsMo, setUtilsMo] = useState("3600");

  // Payroll / Tip-Pool State
  const [minWage, setMinWage] = useState("11.00");
  const [tipPool, setTipPool] = useState("240");
  const [payrollRes, setPayrollRes] = useState<any>(null);

  const { data: kanbanData } = useQuery<{ stages: string[]; orders: any[] }>({
    queryKey: ["/api/pos/floor/kanban"],
  });
  const { data: theftData } = useQuery<any>({
    queryKey: ["/api/pos/floor/theft-audit"],
  });
  const { data: exitData, refetch: refetchExit } = useQuery<any>({
    queryKey: [
      `/api/pos/floor/exit-readiness?monthlySelfServe=${selfServeMo}&monthlyRent=${rentMo}&monthlyUtilities=${utilsMo}`,
    ],
  });

  const advanceMutation = useMutation({
    mutationFn: async ({ id, stage }: { id: string; stage: string }) => {
      const res = await apiRequest("PATCH", `/api/pos/floor/orders/${id}/stage`, { stage });
      return res.json();
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["/api/pos/floor/kanban"] });
      const note = res.readyNotification;
      if (note?.sent) {
        toast({ title: "Ready text sent to customer", description: note.message });
      } else if (note) {
        // Be plain about it: nobody was texted, so staff may need to call.
        const why =
          note.reason === "no_phone"
            ? "There is no phone number on this order."
            : note.reason === "sms_not_configured"
              ? "Texting is not set up for this site yet."
              : "The text could not be delivered.";
        toast({
          title: "Marked ready. No text was sent",
          description: `${why} Call the customer if they are waiting to hear.`,
          variant: "destructive",
        });
      }
    },
  });

  const runPayrollCalc = async () => {
    const res = await apiRequest("POST", "/api/pos/floor/payroll-calc", {
      minimumWage: Number(minWage) || 11,
      totalTipPool: Number(tipPool) || 0,
      staff: [
        {
          name: "Elena (Lead Folder - Piece Rate)",
          role: "folder",
          hoursWorked: 44,
          pieceLbsFolded: 2450,
          pieceRatePerLb: 0.36,
        },
        {
          name: "Marcus (P&D Route Driver)",
          role: "driver",
          hoursWorked: 40,
          hourlyRate: 18.5,
        },
        {
          name: "Store Manager (Scheduling Duties)",
          role: "manager",
          hasHiringOrSchedulingAuthority: true,
          hoursWorked: 40,
          hourlyRate: 24.0,
        },
      ],
    });
    setPayrollRes(await res.json());
  };

  const scaleReader = useRef<any>(null);
  useEffect(
    () => () => {
      scaleReader.current?.cancel().catch(() => {});
    },
    []
  );

  async function connectWebSerialScale() {
    const nav = navigator as any;
    if (!nav.serial) {
      toast({
        title: "WebSerial requires Chrome or Edge",
        description: "Use desktop Chrome/Edge with an NTEP USB scale, or enter gross weight directly.",
        variant: "destructive",
      });
      return;
    }
    try {
      const port = await nav.serial.requestPort();
      await port.open({ baudRate: 9600 });
      setSerialConnected(true);
      toast({ title: "USB scale connected", description: "Reading live weight at 9600 baud." });
      // Keep reading until the scale is unplugged or the page is closed.
      // Frames can arrive split, so only complete lines are parsed.
      const reader = port.readable?.getReader();
      if (!reader) return;
      scaleReader.current = reader;
      const decoder = new TextDecoder();
      let pending = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true });
          const lines = pending.split(/[\r\n]+/);
          pending = (lines.pop() || "").slice(-200);
          for (const line of lines.reverse()) {
            const match = line.match(/(\d+(?:\.\d+)?)/);
            if (match) {
              setGrossWeight(match[1]);
              break;
            }
          }
        }
      } finally {
        reader.releaseLock();
        scaleReader.current = null;
        await port.close().catch(() => {});
        setSerialConnected(false);
      }
    } catch (e: any) {
      toast({
        title: "Scale connection cancelled",
        description: e?.message || "No USB serial port selected.",
      });
    }
  }

  const netLbs = Math.max(0, (Number(grossWeight) || 0) - (Number(tareWeight) || 0));
  const orders = kanbanData?.orders || [];

  return (
    <div className="min-h-screen bg-background">
      <Helmet>
        <title>WDF Production Floor, Theft Guard &amp; Exit Equity | WashBizPro</title>
      </Helmet>
      <AppHeader surface="wdf-floor" />

      <div className="max-w-[1600px] mx-auto px-4 py-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-foreground">
              WDF Production Floor, Theft Guard &amp; Exit Readiness
            </h1>
            <p className="text-sm text-muted-foreground">
              7-column custodial tracking, privacy-safe thermal bag tags, WebSerial USB scale bridge, FLSA payroll rules, and live WashBizHub valuation.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="font-mono">
              Active Tickets: {orders.length}
            </Badge>
            <Button size="sm" variant="outline" onClick={connectWebSerialScale}>
              <Scale className="h-4 w-4 mr-1.5" />
              {serialConnected ? "USB Scale Live" : "Connect USB Scale"}
            </Button>
          </div>
        </div>

        <Tabs defaultValue="kanban" className="space-y-4">
          <TabsList>
            <TabsTrigger value="kanban">
              <Columns3 className="h-4 w-4 mr-1.5" />
              7-Column WDF Kanban
            </TabsTrigger>
            <TabsTrigger value="scale">
              <Scale className="h-4 w-4 mr-1.5" />
              USB Scale &amp; Tare Bridge
            </TabsTrigger>
            <TabsTrigger value="theft">
              <ShieldAlert className="h-4 w-4 mr-1.5" />
              Theft &amp; Shift Variance Guard
            </TabsTrigger>
            <TabsTrigger value="payroll">
              <Calculator className="h-4 w-4 mr-1.5" />
              FLSA Piece-Rate &amp; Tip Pool
            </TabsTrigger>
            <TabsTrigger value="exit">
              <TrendingUp className="h-4 w-4 mr-1.5" />
              WashBizHub SBA Exit Readiness
            </TabsTrigger>
          </TabsList>

          {/* TAB 1: 7-COLUMN KANBAN */}
          <TabsContent value="kanban">
            <div className="flex gap-3 overflow-x-auto pb-4">
              {STAGE_ORDER.map((stageKey, idx) => {
                const colOrders = orders.filter((o) => o.stage === stageKey);
                const nextStage = STAGE_ORDER[idx + 1];
                return (
                  <div
                    key={stageKey}
                    className="w-60 shrink-0 bg-muted border border-border rounded-xl p-3 flex flex-col gap-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-foreground">
                        {STAGE_LABELS[stageKey]}
                      </span>
                      <Badge variant="secondary" className="text-[11px] font-mono">
                        {colOrders.length}
                      </Badge>
                    </div>
                    {colOrders.length === 0 ? (
                      <div className="text-[11px] text-muted-foreground py-6 text-center border border-dashed rounded-lg">
                        Empty
                      </div>
                    ) : (
                      colOrders.map((o) => (
                        <div
                          key={o.id}
                          className="bg-card border rounded-lg p-3 shadow-sm space-y-2 text-xs"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-bold text-foreground">
                              {o.transactionNumber}
                            </span>
                            <Badge
                              variant={o.paymentStatus === "paid" ? "default" : "outline"}
                              className="text-[10px]"
                            >
                              {o.paymentStatus}
                            </Badge>
                          </div>
                          <div className="font-medium text-foreground">{o.customerName}</div>
                          <div className="flex justify-between font-mono text-[11px] text-muted-foreground">
                            <span>{o.totalWeight} lb</span>
                            <span>{fmt(o.total)}</span>
                          </div>
                          <div className="flex gap-1.5 pt-1">
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-[11px]"
                              onClick={() => setPrintTag(o.privacyBagTag)}
                            >
                              <Printer className="h-3 w-3 mr-1" />
                              Bag Tag
                            </Button>
                            {nextStage && (
                              <Button
                                size="sm"
                                className="h-7 px-2 text-[11px] flex-1 bg-secondary hover:bg-accent/90 text-white"
                                onClick={() =>
                                  advanceMutation.mutate({ id: o.id, stage: nextStage })
                                }
                              >
                                Next <ChevronRight className="h-3 w-3 ml-0.5" />
                              </Button>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                );
              })}
            </div>
          </TabsContent>

          {/* TAB 2: WEBSERIAL USB SCALE */}
          <TabsContent value="scale">
            <Card className="max-w-2xl">
              <CardHeader>
                <CardTitle className="text-base">
                  Certified Scale Reader &amp; Single-Pass Tare Deduction
                </CardTitle>
                <CardDescription>
                  Weights &amp; Measures compliant: deduct bag/hamper tare weight once (`0.01 lb` division) before pricing.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="bg-secondary text-white rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-xs text-slate-400 font-mono">NET BILLABLE WEIGHT</div>
                    <div className="text-4xl font-mono font-bold text-emerald-400">
                      {netLbs.toFixed(2)} lb
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-foreground">
                    <div>
                      <Label className="text-xs text-slate-300">Gross Scale (lb)</Label>
                      <Input
                        type="number"
                        step="0.01"
                        value={grossWeight}
                        onChange={(e) => setGrossWeight(e.target.value)}
                        className="bg-card font-mono w-28"
                      />
                    </div>
                    <div>
                      <Label className="text-xs text-slate-300">Bag Tare (lb)</Label>
                      <Input
                        type="number"
                        step="0.01"
                        value={tareWeight}
                        onChange={(e) => setTareWeight(e.target.value)}
                        className="bg-card font-mono w-28"
                      />
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 3: THEFT & VARIANCE GUARD */}
          <TabsContent value="theft">
            <div className="grid md:grid-cols-4 gap-4 mb-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardDescription>Start-to-Ticket Ratio</CardDescription>
                  <CardTitle className="text-2xl font-mono">
                    {theftData?.summary?.startToTicketLoadRatio ?? 1.0}×
                  </CardTitle>
                </CardHeader>
                <CardContent className="text-xs text-emerald-300 flex items-center gap-1">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {theftData?.summary?.ratioStatus === "healthy"
                    ? "Healthy (≤ 1.15×)"
                    : "Investigate unlinked machine starts"}
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardDescription>Cumulative Drawer Variance</CardDescription>
                  <CardTitle className="text-2xl font-mono">
                    {fmt(theftData?.summary?.cumulativeCashVariance ?? 0)}
                  </CardTitle>
                </CardHeader>
                <CardContent className="text-xs text-muted-foreground">
                  Across closed blind-count shifts
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardDescription>Unpaid Ready/Completed</CardDescription>
                  <CardTitle className="text-2xl font-mono">
                    {theftData?.summary?.unpaidReadyOrCompletedCount ?? 0}
                  </CardTitle>
                </CardHeader>
                <CardContent className="text-xs text-muted-foreground">
                  Orders marked done without settlement
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardDescription>Cancelled / Refunded</CardDescription>
                  <CardTitle className="text-2xl font-mono">
                    {theftData?.summary?.cancelledOrRefundedCount ?? 0}
                  </CardTitle>
                </CardHeader>
                <CardContent className="text-xs text-muted-foreground">
                  Logged for owner exception review
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* TAB 4: FLSA PAYROLL & TIP POOL */}
          <TabsContent value="payroll">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  FLSA Piece-Rate Overtime &amp; 29 CFR § 531.54 Tip-Pool Validator
                </CardTitle>
                <CardDescription>
                  Automatically tops up per-pound piece-rate pay to minimum wage, adds 0.5× regular-rate overtime above 40 hrs, and blocks managers/supervisors from tip pools.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <Label className="text-xs">Applicable Min Wage ($/hr)</Label>
                    <Input
                      type="number"
                      value={minWage}
                      onChange={(e) => setMinWage(e.target.value)}
                      className="w-36 font-mono"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Shift/Week Tip Pool ($)</Label>
                    <Input
                      type="number"
                      value={tipPool}
                      onChange={(e) => setTipPool(e.target.value)}
                      className="w-36 font-mono"
                    />
                  </div>
                  <Button
                    onClick={runPayrollCalc}
                    className="bg-accent hover:bg-accent/90 text-accent-foreground"
                  >
                    Run FLSA Compliance Check
                  </Button>
                </div>

                {payrollRes && (
                  <div className="space-y-3 pt-2">
                    <div className="bg-amber-500/10 border border-amber-500/30 text-amber-300 rounded-lg p-3 text-xs flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      {payrollRes.flsaComplianceWarning}
                    </div>
                    <div className="divide-y border rounded-lg bg-card">
                      {payrollRes.payrollRows.map((r: any, i: number) => (
                        <div
                          key={i}
                          className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                        >
                          <div>
                            <span className="font-semibold text-foreground">{r.name}</span>{" "}
                            <Badge variant="outline" className="ml-1">
                              {r.hoursWorked} hrs
                            </Badge>
                          </div>
                          <div className="font-mono space-x-3">
                            <span>Base: {fmt(r.basePay)}</span>
                            <span>OT: {fmt(r.overtimeBonus)}</span>
                            <span>Tips: {fmt(r.tipShare)}</span>
                            <strong className="text-foreground">Total: {fmt(r.totalPay)}</strong>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 5: WASHBIZHUB SBA 7(A) EXIT READINESS */}
          <TabsContent value="exit">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  WashBizHub / Grand Stage Exits - Live SBA 7(a) Exit Readiness
                </CardTitle>
                <CardDescription>
                  Deducts fully loaded WDF/PUD labor (eliminating the 71% M&amp;A labor lie) and benchmarks your real POS run-rate against SBA 1.25× DSCR underwriting rules.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="grid sm:grid-cols-4 gap-3 items-end">
                  <div>
                    <Label className="text-xs">Monthly Self-Serve Vend ($)</Label>
                    <Input
                      type="number"
                      value={selfServeMo}
                      onChange={(e) => setSelfServeMo(e.target.value)}
                      className="font-mono"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Monthly Base Rent + NNN ($)</Label>
                    <Input
                      type="number"
                      value={rentMo}
                      onChange={(e) => setRentMo(e.target.value)}
                      className="font-mono"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Monthly Utilities ($)</Label>
                    <Input
                      type="number"
                      value={utilsMo}
                      onChange={(e) => setUtilsMo(e.target.value)}
                      className="font-mono"
                    />
                  </div>
                  <Button
                    onClick={() => refetchExit()}
                    className="bg-secondary text-white"
                  >
                    Recalculate Valuation
                  </Button>
                </div>

                {exitData && (
                  <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-2">
                    <div className="border rounded-xl p-4 bg-card">
                      <div className="text-xs text-muted-foreground">Bankable As-Is Value</div>
                      <div className="text-2xl font-extrabold font-mono text-emerald-300 mt-1">
                        {fmt(exitData.asIsValuation)}
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-1">
                        Range: {fmt(exitData.valuationRangeLow)} – {fmt(exitData.valuationRangeHigh)}
                      </div>
                    </div>
                    <div className="border rounded-xl p-4 bg-card">
                      <div className="text-xs text-muted-foreground">Recast Annual SDE</div>
                      <div className="text-2xl font-extrabold font-mono text-foreground mt-1">
                        {fmt(exitData.annualRecastBankableSde)}
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-1">
                        At {exitData.impliedMultiple}× SDE (after loaded labor)
                      </div>
                    </div>
                    <div className="border rounded-xl p-4 bg-card">
                      <div className="text-xs text-muted-foreground">SBA 7(a) DSCR (90% LTV)</div>
                      <div className="text-2xl font-extrabold font-mono text-foreground mt-1">
                        {exitData.sba7aDscr}×
                      </div>
                      <div className="text-[11px] mt-1">
                        {exitData.sbaBankable ? (
                          <span className="text-emerald-300 font-semibold">
                            Clears 1.25× SBA Bankable Gate
                          </span>
                        ) : (
                          <span className="text-amber-300 font-semibold">
                            Below 1.25× or Rent &gt; 25%
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="border rounded-xl p-4 bg-card">
                      <div className="text-xs text-muted-foreground">+$1,000/mo Net Lift Impact</div>
                      <div className="text-2xl font-extrabold font-mono text-accent mt-1">
                        +{fmt(exitData.valueLevers?.[0]?.estimatedExitImpact || 49000)}
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-1">
                        Added directly to exit price
                      </div>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>

      {/* PRIVACY-SAFE THERMAL BAG TAG DIALOG */}
      <Dialog open={!!printTag} onOpenChange={() => setPrintTag(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Privacy-Safe Bag &amp; Machine Label</DialogTitle>
            <DialogDescription>
              Customer name, address, phone, and prices are omitted to protect back-room privacy.
            </DialogDescription>
          </DialogHeader>
          {printTag && (
            <div className="border-2 border-dashed border-border rounded-lg p-5 text-center space-y-2 bg-card">
              <div className="font-mono text-3xl font-extrabold tracking-wider text-foreground">
                {printTag.ticketCode}
              </div>
              <div className="text-xs font-bold uppercase text-muted-foreground">
                {printTag.serviceCode} · {printTag.weightLbs} LB
              </div>
              <div className="text-[11px] text-muted-foreground">{printTag.careNotes}</div>
              <div className="font-mono text-xs tracking-[0.25em] text-foreground pt-2">
                |||| ||| ||||| |||| ||| |||||
              </div>
              <Button
                size="sm"
                onClick={() => window.print()}
                className="w-full mt-3 bg-secondary text-white"
              >
                <Printer className="h-4 w-4 mr-1.5" />
                Print 4×2 Thermal Tag
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
