import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import AppHeader from "@/components/AppHeader";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import RouteMap from "@/components/RouteMap";
import { Map as MapIcon } from "lucide-react";
import {
  Truck,
  Navigation,
  Lock,
  Camera,
  QrCode,
  Plus,
  Zap,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";

export default function DriverDispatchPage() {
  const { toast } = useToast();

  // Route creation
  const [routeName, setRouteName] = useState("Tuesday North Metro Route");
  const [selectedRouteId, setSelectedRouteId] = useState<string>("");

  // Add Stop
  const [stopCust, setStopCust] = useState("");
  const [stopAddr, setStopAddr] = useState("");
  const [stopType, setStopType] = useState<"pickup" | "delivery">("pickup");
  const [stopNotes, setStopNotes] = useState("24 lb bag · Gate #4419");

  // Optimization Result
  const [optResult, setOptResult] = useState<any>(null);

  // Driver Curb Controls
  const [barcodeScanned, setBarcodeScanned] = useState(false);
  const [photoNote, setPhotoNote] = useState("");

  // Smart Locker Assignment
  const [doorNum, setDoorNum] = useState("1");
  const [lockerTicket, setLockerTicket] = useState("WB-1048");
  const [lockerPhone, setLockerPhone] = useState("479-555-0194");

  const { data: manifestData } = useQuery<{ routes: any[] }>({
    queryKey: ["/api/pos/logistics/driver/manifest"],
  });
  // Routes and lockers belong to a store, so every call says which one.
  const { data: storeList } = useQuery<any[]>({ queryKey: ["/api/stores"] });
  const [chosenStoreId, setChosenStoreId] = useState<string>("");
  // With several locations the dispatcher picks the store they are working in.
  const storeId: string | undefined =
    storeList?.find((s) => s.id === chosenStoreId)?.id || storeList?.[0]?.id;
  const lockersKey = storeId
    ? `/api/pos/logistics/lockers?laundromatId=${encodeURIComponent(storeId)}`
    : "/api/pos/logistics/lockers";
  const { data: lockerData } = useQuery<{ lockers: any[] }>({ queryKey: [lockersKey] });

  // apiRequest throws "<status>: <body>"; show the server's own sentence.
  const errorText = (err: unknown) => {
    const raw = err instanceof Error ? err.message : String(err);
    const body = raw.replace(/^\d{3}:\s*/, "");
    try {
      return JSON.parse(body).error || body;
    } catch {
      return body;
    }
  };

  const routes = manifestData?.routes || [];
  const activeRoute = routes.find((r) => r.id === selectedRouteId) || routes[0];

  const createRouteMutation = useMutation({
    mutationFn: async () => {
      if (!storeId) throw new Error("Set up your store before creating a route.");
      const res = await apiRequest("POST", "/api/pos/routes", {
        laundromatId: storeId,
        routeName,
        routeType: "pickup_delivery",
        routeDate: new Date().toISOString(),
      });
      // The API answers { route }.
      return (await res.json()).route;
    },
    onSuccess: (created) => {
      setSelectedRouteId(created.id);
      queryClient.invalidateQueries({ queryKey: ["/api/pos/logistics/driver/manifest"] });
      toast({ title: "Route created", description: created.routeName });
    },
    onError: (err) => toast({ title: "Route not created", description: errorText(err), variant: "destructive" }),
  });

  const addStopMutation = useMutation({
    mutationFn: async () => {
      if (!activeRoute) throw new Error("Create a route first");
      const res = await apiRequest("POST", `/api/pos/routes/${activeRoute.id}/stops`, {
        stopType,
        customerName: stopCust || "Residential Stop",
        address: stopAddr,
        specialInstructions: stopNotes,
      });
      return res.json();
    },
    onSuccess: () => {
      setStopCust("");
      setStopAddr("");
      queryClient.invalidateQueries({ queryKey: ["/api/pos/logistics/driver/manifest"] });
      toast({ title: "Stop added to route" });
    },
    onError: (err) => toast({ title: "Stop not added", description: errorText(err), variant: "destructive" }),
  });

  const optimizeMutation = useMutation({
    mutationFn: async (routeId: string) => {
      const res = await apiRequest("POST", `/api/pos/logistics/routes/${routeId}/optimize`, {
        vanCapacityLbs: 450,
        fixedRouteCost: 65,
      });
      return res.json();
    },
    onSuccess: (data) => {
      setOptResult(data.optimization);
      queryClient.invalidateQueries({ queryKey: ["/api/pos/logistics/driver/manifest"] });
      if (data.optimization.capacityExceeded) {
        // The stop order is saved, but this load does not fit the van.
        toast({
          title: "Route is over van capacity",
          description: `Peak load is ${data.optimization.maxVanLoadLbs} lb. Move stops to another route before dispatching.`,
          variant: "destructive",
        });
      } else {
        toast({
          title: "CVRPTW + 2-Opt Optimization Complete",
          description: `${data.optimization.totalMiles} mi · ${data.optimization.estimatedDurationMinutes} min · $0 external API re-bill fee.`,
        });
      }
    },
    onError: (err) => toast({ title: "Route not optimized", description: errorText(err), variant: "destructive" }),
  });

  const completeStopMutation = useMutation({
    mutationFn: async ({
      stopId,
      outcome,
    }: {
      stopId: string;
      outcome: "loaded_to_van" | "completed" | "no_show_nothing_to_pickup";
    }) => {
      const res = await apiRequest("PATCH", `/api/pos/logistics/stops/${stopId}/complete`, {
        outcome,
        barcodeScanned,
        photoProofNote: photoNote,
      });
      return res.json();
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["/api/pos/logistics/driver/manifest"] });
      toast({
        title: res.noShowLogged ? "No-show logged ('Nothing to Pickup')" : "Driver Stop Updated",
        description: res.noShowLogged
          ? "Time and note saved to the stop's history. No photo is attached."
          : "Saved to the stop's history with a timestamp.",
      });
    },
  });

  const assignLockerMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/pos/logistics/lockers/assign", {
        laundromatId: storeId,
        doorNumber: Number(doorNum),
        transactionNumber: lockerTicket,
        customerPhone: lockerPhone,
      });
      return res.json();
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: [lockersKey] });
      toast({
        title: `Locker #${res.doorNumber} Assigned (PIN: ${res.pinCode})`,
        description: res.customerMessage,
      });
    },
    onError: (err) => toast({ title: "Locker not assigned", description: errorText(err), variant: "destructive" }),
  });

  return (
    <div className="min-h-screen bg-background">
      <Helmet>
        <title>CVRPTW Route Dispatch, Driver App &amp; Smart Lockers | WashBizPro</title>
      </Helmet>
      <AppHeader surface="driver-dispatch" />

      <div className="max-w-[1600px] mx-auto px-4 py-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-foreground">
              CVRPTW Hybrid Dispatch, Driver Curb App &amp; 24/7 Smart Lockers
            </h1>
            <p className="text-sm text-muted-foreground">
              Zero-rebill 2-Opt route sequencing, van load release tracking, Uber Direct / DoorDash Drive overflow flags, and dry-run photo proof.
            </p>
          </div>
        </div>

        <Tabs defaultValue="map" className="space-y-4">
          <TabsList className="h-auto flex-wrap">
            <TabsTrigger value="map">
              <MapIcon className="h-4 w-4 mr-1.5" />
              Live Route Map
            </TabsTrigger>
            <TabsTrigger value="optimizer">
              <Navigation className="h-4 w-4 mr-1.5" />
              CVRPTW Route Optimizer
            </TabsTrigger>
            <TabsTrigger value="driver">
              <Truck className="h-4 w-4 mr-1.5" />
              Mobile Driver Curb App
            </TabsTrigger>
            <TabsTrigger value="lockers">
              <Lock className="h-4 w-4 mr-1.5" />
              24/7 Smart Locker Bank
            </TabsTrigger>
          </TabsList>

          <TabsContent value="map">
            <RouteMap laundromatId={storeId} />
          </TabsContent>

          {/* TAB 1: CVRPTW OPTIMIZER */}
          <TabsContent value="optimizer">
            <div className="grid lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 space-y-4">
                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">1. Create or Select Route</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {(storeList?.length || 0) > 1 && (
                      <div>
                        <Label className="text-xs">Store (routes and lockers)</Label>
                        <select
                          value={storeId || ""}
                          onChange={(e) => setChosenStoreId(e.target.value)}
                          className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                          data-testid="select-route-store"
                        >
                          {storeList!.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="flex gap-2">
                      <Input
                        value={routeName}
                        onChange={(e) => setRouteName(e.target.value)}
                        placeholder="Route name"
                      />
                      <Button
                        onClick={() => createRouteMutation.mutate()}
                        className="bg-secondary text-white shrink-0"
                      >
                        <Plus className="h-4 w-4 mr-1" /> New Route
                      </Button>
                    </div>
                    {routes.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {routes.map((r) => (
                          <Button
                            key={r.id}
                            size="sm"
                            variant={activeRoute?.id === r.id ? "default" : "outline"}
                            onClick={() => setSelectedRouteId(r.id)}
                            className="text-xs"
                          >
                            {r.routeName} ({r.stops?.length || 0})
                          </Button>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>

                {activeRoute && (
                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base">
                        2. Add Stop to {activeRoute.routeName}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant={stopType === "pickup" ? "default" : "outline"}
                          onClick={() => setStopType("pickup")}
                        >
                          Dirty Pickup (+Load)
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={stopType === "delivery" ? "default" : "outline"}
                          onClick={() => setStopType("delivery")}
                        >
                          Clean Delivery (−Load)
                        </Button>
                      </div>
                      <Input
                        value={stopCust}
                        onChange={(e) => setStopCust(e.target.value)}
                        placeholder="Customer or B2B Hotel Name"
                      />
                      <Input
                        value={stopAddr}
                        onChange={(e) => setStopAddr(e.target.value)}
                        placeholder="Street Address, City, State ZIP"
                      />
                      <Input
                        value={stopNotes}
                        onChange={(e) => setStopNotes(e.target.value)}
                        placeholder="e.g. 28 lb bag · Gate #4419"
                      />
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          onClick={() => addStopMutation.mutate()}
                          className="flex-1"
                        >
                          Add Stop
                        </Button>
                        <Button
                          onClick={() => optimizeMutation.mutate(activeRoute.id)}
                          disabled={!activeRoute.stops?.length || optimizeMutation.isPending}
                          className="flex-1 bg-accent hover:bg-accent/90 text-accent-foreground"
                        >
                          <Zap className="h-4 w-4 mr-1.5" />
                          Optimize CVRPTW
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                )}
              </div>

              <div className="lg:col-span-7 space-y-4">
                {optResult && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <Card>
                      <CardContent className="p-3.5">
                        <div className="text-[11px] text-muted-foreground">Optimized Distance</div>
                        <div className="text-xl font-bold font-mono">{optResult.totalMiles} mi</div>
                      </CardContent>
                    </Card>
                    <Card>
                      <CardContent className="p-3.5">
                        <div className="text-[11px] text-muted-foreground">Est. Route Time</div>
                        <div className="text-xl font-bold font-mono">
                          {optResult.estimatedDurationMinutes} min
                        </div>
                      </CardContent>
                    </Card>
                    <Card>
                      <CardContent className="p-3.5">
                        <div className="text-[11px] text-muted-foreground">Driver Cost / lb</div>
                        <div className="text-xl font-bold font-mono text-emerald-300">
                          ${optResult.unitEconomics.driverCostPerLb}
                        </div>
                      </CardContent>
                    </Card>
                    <Card>
                      <CardContent className="p-3.5">
                        <div className="text-[11px] text-muted-foreground">Peak Van Load</div>
                        <div
                          className={`text-xl font-bold font-mono ${optResult.capacityExceeded ? "text-red-400" : ""}`}
                        >
                          {optResult.maxVanLoadLbs} lb
                        </div>
                        {optResult.capacityExceeded && (
                          <div className="text-[11px] font-semibold text-red-400">
                            Over van capacity. Split this route before dispatch.
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  </div>
                )}

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="text-base">
                      Sequenced Manifest &amp; Gig Overflow Recommendations
                    </CardTitle>
                    <CardDescription>
                      Outlier low-weight stops (&gt;6 mi detour, &lt;22 lb) are automatically flagged for Uber Direct ($6.99+) or DoorDash Drive ($7.49+) to protect route density.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {!activeRoute?.stops?.length ? (
                      <p className="text-sm text-muted-foreground py-6 text-center">
                        Add stops to your route and click Optimize CVRPTW.
                      </p>
                    ) : (
                      <div className="divide-y">
                        {(optResult?.stops || activeRoute.stops).map((s: any, idx: number) => (
                          <div
                            key={s.id}
                            className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                          >
                            <div>
                              <span className="font-mono font-bold mr-2">
                                #{s.sequenceNumber || s.stopNumber || idx + 1}
                              </span>
                              <span className="font-semibold text-foreground">{s.customerName}</span>
                              <Badge variant="outline" className="ml-2 capitalize">
                                {s.stopType}
                              </Badge>
                              <div className="text-muted-foreground mt-0.5">{s.address}</div>
                            </div>
                            <div className="text-right space-y-1">
                              {s.dispatchRecommendation === "gig_overflow_candidate" ? (
                                <Badge className="bg-amber-600 text-white">
                                  Gig Overflow (Uber ${s.estimatedUberDirectFee} / DD $
                                  {s.estimatedDoorDashDriveFee})
                                </Badge>
                              ) : (
                                <Badge className="bg-emerald-700 text-white">In-House Fleet</Badge>
                              )}
                              {s.legMiles !== undefined && (
                                <div className="font-mono text-[11px] text-muted-foreground">
                                  +{s.legMiles} mi · Van: {s.vanLoadAfterStopLbs} lb
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            </div>
          </TabsContent>

          {/* TAB 2: MOBILE DRIVER CURB APP */}
          <TabsContent value="driver">
            <Card className="max-w-2xl">
              <CardHeader>
                <CardTitle className="text-base">Mobile Driver Curb Execution</CardTitle>
                <CardDescription>
                  Mark bags loaded, complete stops, or log a timestamped "Nothing to Pickup" no-show with a note. Photo upload is not available yet, so a no-show is recorded with time and note only.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center gap-4 text-xs border rounded-lg p-3 bg-background">
                  <label className="flex items-center gap-2">
                    <Checkbox
                      checked={barcodeScanned}
                      onCheckedChange={(v) => setBarcodeScanned(!!v)}
                    />
                    <QrCode className="h-4 w-4" />
                    <span>Bag Barcode Scanned</span>
                  </label>
                  <div className="flex-1 min-w-[200px] flex items-center gap-2">
                    <Camera className="h-4 w-4 text-muted-foreground shrink-0" />
                    <Input
                      value={photoNote}
                      onChange={(e) => setPhotoNote(e.target.value)}
                      placeholder="Note for this stop (what you saw, gate code, time)"
                      className="h-8 text-xs bg-card"
                    />
                  </div>
                </div>

                {!activeRoute?.stops?.length ? (
                  <p className="text-sm text-muted-foreground">No active stops assigned.</p>
                ) : (
                  <div className="space-y-3">
                    {activeRoute.stops.map((stop: any) => (
                      <div key={stop.id} className="border rounded-xl p-4 bg-card space-y-2.5">
                        <div className="flex items-center justify-between">
                          <div className="font-semibold text-sm">
                            #{stop.stopNumber} · {stop.customerName}
                          </div>
                          <Badge variant="secondary" className="capitalize">
                            {stop.status}
                          </Badge>
                        </div>
                        <div className="text-xs text-muted-foreground">{stop.address}</div>
                        {stop.specialInstructions && (
                          <div className="text-xs bg-amber-500/10 border border-amber-500/30 text-amber-300 px-2.5 py-1.5 rounded">
                            {stop.specialInstructions}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-2 pt-1">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              completeStopMutation.mutate({
                                stopId: stop.id,
                                outcome: "loaded_to_van",
                              })
                            }
                          >
                            Scan Load to Van
                          </Button>
                          <Button
                            size="sm"
                            className="bg-emerald-700 hover:bg-emerald-800 text-white"
                            onClick={() =>
                              completeStopMutation.mutate({
                                stopId: stop.id,
                                outcome: "completed",
                              })
                            }
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                            Complete Stop
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={() =>
                              completeStopMutation.mutate({
                                stopId: stop.id,
                                outcome: "no_show_nothing_to_pickup",
                              })
                            }
                          >
                            <AlertCircle className="h-3.5 w-3.5 mr-1" />
                            Nothing to Pickup
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* TAB 3: 24/7 SMART LOCKERS */}
          <TabsContent value="lockers">
            <div className="grid lg:grid-cols-12 gap-6">
              <Card className="lg:col-span-4">
                <CardHeader>
                  <CardTitle className="text-base">Assign Order to 24/7 Smart Locker</CardTitle>
                  <CardDescription>
                    Generates a single-use 6-digit pickup PIN so customers retrieve finished bags after hours.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div>
                    <Label className="text-xs">Compartment Door (1–12)</Label>
                    <Input
                      type="number"
                      min={1}
                      max={12}
                      value={doorNum}
                      onChange={(e) => setDoorNum(e.target.value)}
                      className="font-mono"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Order Ticket #</Label>
                    <Input
                      value={lockerTicket}
                      onChange={(e) => setLockerTicket(e.target.value)}
                      className="font-mono"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Customer Mobile Phone</Label>
                    <Input
                      value={lockerPhone}
                      onChange={(e) => setLockerPhone(e.target.value)}
                    />
                  </div>
                  <Button
                    onClick={() => assignLockerMutation.mutate()}
                    className="w-full bg-accent hover:bg-accent/90 text-accent-foreground"
                  >
                    Assign Door &amp; Generate PIN
                  </Button>
                </CardContent>
              </Card>

              <div className="lg:col-span-8 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                {(lockerData?.lockers || []).map((door: any) => {
                  const occupied = door.status !== "available";
                  return (
                    <div
                      key={door.doorNumber}
                      className={`border rounded-xl p-3.5 space-y-1.5 ${
                        occupied
                          ? "bg-amber-500/10 border-amber-500/30"
                          : "bg-card border-border"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-sm">
                          Door #{door.doorNumber}
                        </span>
                        <Badge variant={occupied ? "default" : "secondary"} className="text-[10px]">
                          {occupied ? "Ready" : "Open"}
                        </Badge>
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {door.size === "large_comforter" ? "XL Comforter" : "Standard Bag"}
                      </div>
                      {occupied && (
                        <div className="pt-1 border-t text-xs font-mono">
                          <div>{door.transactionNumber}</div>
                          <div className="text-emerald-300 font-bold">PIN: {door.pinCode}</div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
