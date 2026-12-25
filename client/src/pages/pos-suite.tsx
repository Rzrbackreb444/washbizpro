import { useState, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { errorText } from "@/lib/api-error";
import { Helmet } from "react-helmet-async";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import WdfPricingCalculator, { type CalculationResult } from "@/components/pos/WdfPricingCalculator";
import WdfSubscriptionManager from "@/components/pos/WdfSubscriptionManager";
import WdfPricingConfig from "@/components/pos/WdfPricingConfig";
import {
  ShoppingCart,
  Users,
  DollarSign,
  CreditCard,
  Banknote,
  Receipt,
  Search,
  Plus,
  Minus,
  Trash2,
  Clock,
  Scale,
  Shirt,
  Truck,
  Wind,
  Droplets,
  CheckCircle2,
  AlertCircle,
  BarChart3,
  TrendingUp,
  Wallet,
  Calculator,
  History,
  Star,
  UserCheck,
  Printer,
  X,
  ChevronRight,
  Settings,
  Package,
} from "lucide-react";
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";

// Register services and tax come from the server (GET /api/pos/register-catalog),
// priced from the store's own pricing configuration. Nothing is hardcoded
// here anymore — the server re-prices every sale from the same source.
type RegisterService = {
  id: string;
  name: string;
  unit: "lb" | "flat";
  pricePerLb?: number;
  price?: number;
};

const SERVICE_ICONS: Record<string, typeof Droplets> = {
  wash: Droplets,
  dry: Wind,
  fold: Shirt,
  wash_dry_fold: Shirt,
  pickup: Truck,
  delivery: Truck,
  express: Clock,
};

const PAYMENT_METHODS = [
  { id: "cash", name: "Cash", icon: Banknote },
  { id: "card", name: "Card", icon: CreditCard },
  { id: "account", name: "Account", icon: Wallet },
];

type CartItem = {
  id: string;
  serviceId: string;
  name: string;
  quantity: number;
  weight?: number;
  unitPrice: number;
  unit: string;
  subtotal: number;
};

type Customer = {
  id: string;
  accountName: string;
  contactName: string;
  phone: string;
  email?: string;
  currentBalance: number;
  loyaltyPoints: number;
};

type Transaction = {
  id: string;
  transactionNumber: string;
  customerName: string;
  total: number;
  paymentMethod: string;
  status: string;
  createdAt: string;
  orderType: string;
  paymentStatus?: string;
  refundedAmount?: string | null;
};

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount);
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

import CardPaymentForm from "@/components/pos/CardPaymentForm";
import OrdersPanel from "@/components/pos/OrdersPanel";
import WeightKeypad from "@/components/pos/WeightKeypad";
import AppHeader from "@/components/AppHeader";
import { Link } from "wouter";

export default function PosSuite() {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState("register");
  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [customerSearch, setCustomerSearch] = useState("");
  const [selectedPayment, setSelectedPayment] = useState<string>("cash");
  const [weightInput, setWeightInput] = useState<Record<string, string>>({});
  const [quantityInput, setQuantityInput] = useState<Record<string, number>>({});
  
  const [openingCash, setOpeningCash] = useState("");
  const [closingCash, setClosingCash] = useState("");
  const [showStartShiftDialog, setShowStartShiftDialog] = useState(false);
  const [showEndShiftDialog, setShowEndShiftDialog] = useState(false);
  const [showReceiptDialog, setShowReceiptDialog] = useState(false);
  const [showCardDialog, setShowCardDialog] = useState(false);
  const [cardTransaction, setCardTransaction] = useState<any>(null);
  const [keypadService, setKeypadService] = useState<RegisterService | null>(null);
  const [lastTransaction, setLastTransaction] = useState<any>(null);
  
  const [cashBreakdown, setCashBreakdown] = useState({
    hundreds: 0, fifties: 0, twenties: 0, tens: 0, fives: 0, ones: 0,
    quarters: 0, dimes: 0, nickels: 0, pennies: 0
  });

  // Which store this register is ringing for. Everything below names it.
  const { data: storesRaw, isFetched: storesFetched } = useQuery<any[]>({ queryKey: ['/api/stores'] });
  const stores = Array.isArray(storesRaw) ? storesRaw : [];
  const [pickedStore, setPickedStore] = useState<string>(() => {
    try { return localStorage.getItem("register-store") || ""; } catch { return ""; }
  });
  const storeId: string = (stores.some((s) => s.id === pickedStore) ? pickedStore : stores[0]?.id) || "";
  const storeParam = storeId ? `?laundromatId=${storeId}` : "";
  const chooseStore = (id: string) => {
    setPickedStore(id);
    clearCart();
    try { localStorage.setItem("register-store", id); } catch { /* private window: this visit only */ }
  };
  const refreshMoney = () => {
    for (const path of ['transactions/today', 'summary/today', 'shifts/current']) {
      queryClient.invalidateQueries({ queryKey: [`/api/pos/${path}${storeParam}`] });
    }
  };

  const { data: customersRaw, isError: customersError, refetch: refetchCustomers } = useQuery<Customer[] | { customers?: Customer[] }>({
    queryKey: [`/api/pos/customers${storeParam}`],
    enabled: storesFetched,
  });
  const customers: Customer[] = Array.isArray(customersRaw)
    ? customersRaw
    : Array.isArray(customersRaw?.customers)
    ? customersRaw.customers
    : [];

  const { data: todayTransactionsRaw } = useQuery<Transaction[] | { transactions?: Transaction[] }>({
    queryKey: [`/api/pos/transactions/today${storeParam}`],
    enabled: storesFetched,
  });
  const todayTransactions: Transaction[] = Array.isArray(todayTransactionsRaw)
    ? todayTransactionsRaw
    : Array.isArray(todayTransactionsRaw?.transactions)
    ? todayTransactionsRaw.transactions
    : [];

  // The server knows whether a shift is open; a refresh or a second screen
  // must not forget it.
  const { data: currentShift } = useQuery<any>({
    queryKey: [`/api/pos/shifts/current${storeParam}`],
    enabled: storesFetched,
    staleTime: 0,
  });
  const shiftOpen = !!currentShift?.id;
  const drawer = currentShift?.drawer;
  const expectedCash = Number(drawer?.expectedCash) || 0;

  const { data: dailySummary } = useQuery({
    queryKey: [`/api/pos/summary/today${storeParam}`],
    enabled: storesFetched,
  });

  const {
    data: catalog,
    isLoading: catalogLoading,
    isError: catalogError,
    error: catalogErrorObj,
    refetch: refetchCatalog,
  } = useQuery<{ services: RegisterService[]; taxRatePercent: number }>({
    queryKey: [`/api/pos/register-catalog${storeParam}`],
    enabled: storesFetched,
  });
  const catalogErrorText = catalogError ? String((catalogErrorObj as any)?.message || "") : "";
  const catalogNoStore = catalogErrorText.includes("No laundromat associated");
  const services: RegisterService[] = catalog?.services ?? [];
  const taxRatePercent = catalog?.taxRatePercent ?? 0;
  const taxRate = taxRatePercent / 100;

  const filteredCustomers = useMemo(() => {
    if (!customerSearch) return [];
    const search = customerSearch.toLowerCase();
    return (customers as Customer[]).filter(c => 
      c.accountName?.toLowerCase().includes(search) ||
      c.contactName?.toLowerCase().includes(search) ||
      c.phone?.includes(search)
    ).slice(0, 5);
  }, [customers, customerSearch]);

  const cartTotals = useMemo(() => {
    const subtotal = cart.reduce((sum, item) => sum + item.subtotal, 0);
    const tax = subtotal * taxRate;
    const total = subtotal + tax;
    return { subtotal, tax, total };
  }, [cart, taxRate]);

  const addToCart = (service: RegisterService, weightOverride?: number) => {
    const weight = weightOverride ?? parseFloat(weightInput[service.id] || "0");
    const quantity = quantityInput[service.id] || 1;

    if (service.unit === "lb" && weight <= 0) {
      // No error toast: the keypad IS the weight entry. Open it.
      setKeypadService(service);
      return;
    }

    const unitPrice = service.unit === "lb" ? service.pricePerLb! : service.price!;
    const subtotal = service.unit === "lb" ? weight * unitPrice : quantity * unitPrice;

    const newItem: CartItem = {
      id: `${service.id}-${Date.now()}`,
      serviceId: service.id,
      name: service.name,
      quantity: service.unit === "lb" ? 1 : quantity,
      weight: service.unit === "lb" ? weight : undefined,
      unitPrice,
      unit: service.unit,
      subtotal,
    };

    setCart(prev => [...prev, newItem]);
    setWeightInput(prev => ({ ...prev, [service.id]: "" }));
    setQuantityInput(prev => ({ ...prev, [service.id]: 1 }));
    // No toast on every add — the cart panel updating is the feedback.
  };

  const removeFromCart = (itemId: string) => {
    setCart(prev => prev.filter(item => item.id !== itemId));
  };

  const clearCart = () => {
    setCart([]);
    setSelectedCustomer(null);
    setSelectedPayment("cash");
  };

  const createTransactionMutation = useMutation({
    mutationFn: async (data: any) => {
      return apiRequest('/api/pos/transactions', {
        method: 'POST',
        body: JSON.stringify(data),
      });
    },
    onSuccess: (data) => {
      // Card sales are created unpaid; the card dialog collects the card and
      // the server confirms before anything is treated as paid.
      if (data.paymentMethod === "card" && data.paymentStatus !== "paid") {
        setCardTransaction(data);
        setShowCardDialog(true);
        return;
      }
      setLastTransaction(data);
      setShowReceiptDialog(true);
      clearCart();
      refreshMoney();
      toast({
        title: data.paymentStatus === "paid" ? "Transaction Complete" : "Charged to Account",
        description: data.paymentStatus === "paid" ? "Payment processed successfully" : "Balance added to the customer account",
      });
    },
    onError: (e) => {
      toast({ title: "Sale not saved", description: errorText(e, "Failed to process transaction"), variant: "destructive" });
    },
  });

  const handleCheckout = () => {
    if (cart.length === 0) {
      toast({ title: "Cart empty", description: "Add items to cart first", variant: "destructive" });
      return;
    }

    const transactionData = {
      laundromatId: storeId || undefined,
      customerId: selectedCustomer?.id,
      customerName: selectedCustomer?.contactName || "Walk-in",
      items: cart.map(item => ({
        serviceId: item.serviceId,
        name: item.name,
        quantity: item.quantity,
        weight: item.weight,
        unitPrice: item.unitPrice,
        subtotal: item.subtotal,
      })),
      subtotal: cartTotals.subtotal,
      tax: cartTotals.tax,
      total: cartTotals.total,
      paymentMethod: selectedPayment,
      status: "completed",
    };

    createTransactionMutation.mutate(transactionData);
  };

  const handleCardPaid = () => {
    if (cardTransaction) {
      setLastTransaction({ ...cardTransaction, paymentStatus: "paid" });
    }
    setShowCardDialog(false);
    setCardTransaction(null);
    setShowReceiptDialog(true);
    clearCart();
    refreshMoney();
    toast({ title: "Payment Complete", description: "Card payment confirmed by the server" });
  };

  const handleCardCancel = () => {
    setShowCardDialog(false);
    setCardTransaction(null);
    clearCart();
    refreshMoney();
    toast({ title: "Card Payment Cancelled", description: "The order was saved as unpaid. Find it in the Orders tab to collect or void it.", variant: "destructive" });
  };

  const startShiftMutation = useMutation({
    mutationFn: async (data: { openingCash: number }) => {
      return apiRequest('/api/pos/shifts/start', {
        method: 'POST',
        body: JSON.stringify({ ...data, laundromatId: storeId || undefined }),
      });
    },
    onSuccess: () => {
      setShowStartShiftDialog(false);
      setOpeningCash("");
      refreshMoney();
      toast({ title: "Shift Started", description: `Opening cash: ${formatCurrency(parseFloat(openingCash))}` });
    },
    onError: (e) => {
      refreshMoney();
      toast({ title: "Shift not started", description: errorText(e), variant: "destructive" });
    },
  });

  const endShiftMutation = useMutation({
    mutationFn: async (data: { closingCash: number; cashBreakdown: typeof cashBreakdown }) => {
      return apiRequest('/api/pos/shifts/end', {
        method: 'POST',
        body: JSON.stringify({ ...data, laundromatId: storeId || undefined }),
      });
    },
    onSuccess: (data: any) => {
      setShowEndShiftDialog(false);
      setClosingCash("");
      refreshMoney();
      const off = Number(data?.variance) || 0;
      toast({
        title: "Shift Ended",
        description:
          off === 0
            ? "The drawer matches to the penny."
            : `The drawer is ${formatCurrency(Math.abs(off))} ${off > 0 ? "over" : "short"}.`,
      });
    },
    onError: (e) => {
      refreshMoney();
      toast({ title: "Shift not ended", description: errorText(e), variant: "destructive" });
    },
  });

  const calculateCashTotal = () => {
    return (
      cashBreakdown.hundreds * 100 +
      cashBreakdown.fifties * 50 +
      cashBreakdown.twenties * 20 +
      cashBreakdown.tens * 10 +
      cashBreakdown.fives * 5 +
      cashBreakdown.ones * 1 +
      cashBreakdown.quarters * 0.25 +
      cashBreakdown.dimes * 0.1 +
      cashBreakdown.nickels * 0.05 +
      cashBreakdown.pennies * 0.01
    );
  };

  const cashVariance = Math.round((calculateCashTotal() - expectedCash) * 100) / 100;

  // Reports are computed from today's REAL transactions and the server's
  // daily summary. (These charts used to render Math.random() revenue and
  // invented breakdowns.)
  const soldToday = useMemo(() => todayTransactions.filter((t) => t.status !== "cancelled"), [todayTransactions]);
  const netOf = (t: Transaction) => (Number(t.total) || 0) - (Number(t.refundedAmount) || 0);
  const hourlyData = useMemo(() => {
    const hours = Array.from({ length: 12 }, (_, i) => ({
      hour: `${i + 8}:00`,
      revenue: 0,
      transactions: 0,
    }));
    for (const txn of soldToday) {
      const h = new Date(txn.createdAt).getHours();
      if (h >= 8 && h < 20) {
        hours[h - 8].revenue += netOf(txn);
        hours[h - 8].transactions += 1;
      }
    }
    return hours.map((x) => ({ ...x, revenue: Math.round(x.revenue * 100) / 100 }));
  }, [soldToday]);

  const paymentBreakdown = useMemo(() => {
    const s: any = dailySummary || {};
    const total = Number(s.totalSales) || 0;
    const pct = (v: any) => (total > 0 ? Math.round(((Number(v) || 0) / total) * 100) : 0);
    return [
      { name: "Cash", value: pct(s.totalCashSales), color: "#10B981" },
      { name: "Card", value: pct(s.totalCardSales), color: "#3B82F6" },
      { name: "Account", value: pct(s.totalAccountSales), color: "#17b3a6" },
    ];
  }, [dailySummary]);

  const serviceBreakdown = useMemo(() => {
    const names: Record<string, string> = {
      wash_dry_fold: "Wash & Fold",
      dry_cleaning: "Dry Cleaning",
      pickup_delivery: "Pickup/Delivery",
      alterations: "Alterations",
      self_service: "Self Service",
    };
    const byType = new Map<string, { name: string; count: number; revenue: number }>();
    for (const txn of soldToday) {
      const key = txn.orderType || "wash_dry_fold";
      const entry = byType.get(key) || { name: names[key] || key, count: 0, revenue: 0 };
      entry.count += 1;
      entry.revenue += netOf(txn);
      byType.set(key, entry);
    }
    return Array.from(byType.values()).map((e) => ({
      ...e,
      revenue: Math.round(e.revenue * 100) / 100,
    }));
  }, [soldToday]);

  return (
    <>
      <Helmet>
        <title>POS Suite - Transaction Register | WashBizPro</title>
        <meta name="description" content="Enterprise-grade Point of Sale system for laundromat operations" />
      </Helmet>

      <div className="min-h-screen bg-background">
        <AppHeader surface="register" />
        <div className="border-b bg-card">
          <div className="max-w-7xl mx-auto px-4 py-4">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-lg bg-[#1d3f63] flex items-center justify-center">
                  <ShoppingCart className="h-5 w-5 text-[#17b3a6]" />
                </div>
                <div>
                  <h1 className="text-xl font-bold text-foreground" data-testid="text-page-title">POS Suite</h1>
                  <p className="text-sm text-muted-foreground">Transaction Management</p>
                </div>
              </div>
              
              <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-4">
                {stores.length > 1 && (
                  <Select value={storeId} onValueChange={chooseStore}>
                    <SelectTrigger className="w-44" data-testid="select-register-store">
                      <SelectValue placeholder="Choose a store" />
                    </SelectTrigger>
                    <SelectContent>
                      {stores.map((s) => (
                        <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <Badge 
                  variant={shiftOpen ? "default" : "secondary"}
                  className={shiftOpen ? "bg-emerald-500" : ""}
                  data-testid="badge-shift-status"
                >
                  {shiftOpen ? "Shift Open" : "Shift Closed"}
                </Badge>
                
                {!shiftOpen ? (
                  <Button 
                    onClick={() => setShowStartShiftDialog(true)}
                    className="bg-[#1d3f63] hover:bg-[#1d3f63]"
                    data-testid="button-start-shift"
                  >
                    <Clock className="h-4 w-4 mr-2" />
                    Start Shift
                  </Button>
                ) : (
                  <Button 
                    variant="outline"
                    onClick={() => {
                      const counted = calculateCashTotal();
                      if (counted > 0) setClosingCash(counted.toFixed(2));
                      setShowEndShiftDialog(true);
                    }}
                    data-testid="button-end-shift"
                  >
                    End Shift
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="max-w-7xl mx-auto px-4 py-6">
          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList className="flex w-full max-w-5xl justify-start overflow-x-auto mb-6">
              <TabsTrigger value="register" data-testid="tab-register">
                <ShoppingCart className="h-4 w-4 mr-2" />
                Register
              </TabsTrigger>
              <TabsTrigger value="orders" data-testid="tab-orders">
                <Receipt className="h-4 w-4 mr-2" />
                Orders
              </TabsTrigger>
              <TabsTrigger value="wdf-pricing" data-testid="tab-wdf-pricing">
                <Scale className="h-4 w-4 mr-2" />
                WDF Pricing
              </TabsTrigger>
              <TabsTrigger value="subscriptions" data-testid="tab-subscriptions">
                <Package className="h-4 w-4 mr-2" />
                Subscriptions
              </TabsTrigger>
              <TabsTrigger value="drawer" data-testid="tab-drawer">
                <Banknote className="h-4 w-4 mr-2" />
                Drawer
              </TabsTrigger>
              <TabsTrigger value="summary" data-testid="tab-summary">
                <BarChart3 className="h-4 w-4 mr-2" />
                Summary
              </TabsTrigger>
              <TabsTrigger value="customers" data-testid="tab-customers">
                <Users className="h-4 w-4 mr-2" />
                Customers
              </TabsTrigger>
              <TabsTrigger value="settings" data-testid="tab-settings">
                <Settings className="h-4 w-4 mr-2" />
                Settings
              </TabsTrigger>
            </TabsList>

            <TabsContent value="register" className="space-y-0">
              <div className="grid lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 space-y-6">
                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-lg flex items-center gap-2">
                        <Shirt className="h-5 w-5" />
                        Services
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {catalogLoading && (
                        <p className="text-sm text-muted-foreground py-4">Loading services from your store pricing…</p>
                      )}
                      {!catalogLoading && catalogError && catalogNoStore && (
                        <div className="py-6 text-center space-y-3">
                          <p className="font-medium">No store is set up yet</p>
                          <p className="text-sm text-muted-foreground max-w-md mx-auto">
                            The register sells from a store's pricing, and this account doesn't
                            have a store yet. Set one up and this screen fills in.
                          </p>
                          <Button className="bg-[#17b3a6] hover:bg-[#0e8f84] text-white" asChild>
                            <Link href="/onboarding">Set up your store</Link>
                          </Button>
                        </div>
                      )}
                      {!catalogLoading && catalogError && !catalogNoStore && (
                        <div className="py-6 text-center space-y-3">
                          <p className="font-medium">Couldn't load your services</p>
                          <p className="text-sm text-muted-foreground">
                            Something went wrong reaching the server — this isn't an empty price book.
                          </p>
                          <Button variant="outline" onClick={() => refetchCatalog()}>Retry</Button>
                        </div>
                      )}
                      {!catalogLoading && !catalogError && services.length === 0 && (
                        <div className="py-6 text-center space-y-3">
                          <p className="font-medium">No services configured yet</p>
                          <p className="text-sm text-muted-foreground max-w-md mx-auto">
                            Services come from your store's wash-dry-fold pricing. Add your
                            per-pound price and services in the Settings tab and they'll appear here.
                          </p>
                          <Button variant="outline" onClick={() => setActiveTab("settings")}>
                            Open pricing settings
                          </Button>
                        </div>
                      )}
                      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        {services.map((service) => { const ServiceIcon = SERVICE_ICONS[service.id] || Package; return (
                          <div 
                            key={service.id}
                            className="border rounded-lg p-4 hover-elevate cursor-pointer"
                            data-testid={`service-${service.id}`}
                          >
                            <div className="flex items-center gap-3 mb-3">
                              <div className="h-10 w-10 rounded-lg bg-muted flex items-center justify-center">
                                <ServiceIcon className="h-5 w-5 text-foreground" />
                              </div>
                              <div>
                                <h4 className="font-semibold">{service.name}</h4>
                                <p className="text-sm text-muted-foreground">
                                  {service.unit === "lb" 
                                    ? `${formatCurrency(service.pricePerLb!)}/lb` 
                                    : formatCurrency(service.price!)}
                                </p>
                              </div>
                            </div>
                            
                            <div className="flex items-center gap-2">
                              {service.unit === "lb" ? (
                                <div className="flex-1 flex items-center gap-2">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="min-h-[48px] flex-1 text-base tabular-nums"
                                    onClick={() => setKeypadService(service)}
                                    data-testid={`input-weight-${service.id}`}
                                  >
                                    {weightInput[service.id] ? `${weightInput[service.id]} lb` : "Enter weight"}
                                  </Button>
                                  <span className="text-sm text-muted-foreground">lbs</span>
                                </div>
                              ) : (
                                <div className="flex-1 flex items-center gap-2">
                                  <Button
                                    size="icon"
                                    variant="outline"
                                    className="h-12 w-12 shrink-0"
                                    onClick={() => setQuantityInput(prev => ({ ...prev, [service.id]: Math.max(1, (prev[service.id] || 1) - 1) }))}
                                    data-testid={`button-qty-minus-${service.id}`}
                                  >
                                    <Minus className="h-4 w-4" />
                                  </Button>
                                  <span className="w-8 text-center">{quantityInput[service.id] || 1}</span>
                                  <Button
                                    size="icon"
                                    variant="outline"
                                    className="h-12 w-12 shrink-0"
                                    onClick={() => setQuantityInput(prev => ({ ...prev, [service.id]: (prev[service.id] || 1) + 1 }))}
                                    data-testid={`button-qty-plus-${service.id}`}
                                  >
                                    <Plus className="h-4 w-4" />
                                  </Button>
                                </div>
                              )}
                              <Button
                                size="sm"
                                className="min-h-[48px] px-4 bg-[#17b3a6] hover:bg-[#0e8f84] text-white"
                                onClick={() => addToCart(service)}
                                data-testid={`button-add-${service.id}`}
                              >
                                Add
                              </Button>
                            </div>
                          </div>
                        ); })}
                      </div>
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-lg flex items-center gap-2">
                        <History className="h-5 w-5" />
                        Recent Transactions
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ScrollArea className="h-48">
                        <div className="space-y-2">
                          {(todayTransactions as Transaction[]).slice(0, 10).map((txn) => (
                            <div 
                              key={txn.id}
                              className="flex items-center justify-between p-3 border rounded-lg"
                              data-testid={`transaction-${txn.id}`}
                            >
                              <div className="flex items-center gap-3">
                                <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center">
                                  <Receipt className="h-4 w-4" />
                                </div>
                                <div>
                                  <p className="font-medium">{txn.customerName}</p>
                                  <p className="text-xs text-muted-foreground">
                                    {txn.transactionNumber} • {new Date(txn.createdAt).toLocaleTimeString()}
                                  </p>
                                </div>
                              </div>
                              <div className="text-right">
                                <p className="font-semibold">{formatCurrency(txn.total)}</p>
                                <Badge variant="secondary" className="text-xs">
                                  {txn.status === "cancelled"
                                    ? "void"
                                    : txn.paymentStatus === "unpaid"
                                    ? "not paid"
                                    : txn.paymentStatus === "refunded"
                                    ? "refunded"
                                    : txn.paymentMethod}
                                </Badge>
                              </div>
                            </div>
                          ))}
                          {(todayTransactions as Transaction[]).length === 0 && (
                            <p className="text-center text-muted-foreground py-8">No transactions today</p>
                          )}
                        </div>
                      </ScrollArea>
                    </CardContent>
                  </Card>
                </div>

                <div className="space-y-6">
                  <Card>
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-lg flex items-center gap-2">
                          <Users className="h-5 w-5" />
                          Customer
                        </CardTitle>
                        {selectedCustomer && (
                          <Button 
                            variant="ghost" 
                            size="sm"
                            onClick={() => {
                              setSelectedCustomer(null);
                              setCustomerSearch("");
                            }}
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </CardHeader>
                    <CardContent>
                      {selectedCustomer ? (
                        <div className="space-y-3">
                          <div className="flex items-center gap-3">
                            <div className="h-12 w-12 rounded-full bg-[#1d3f63] flex items-center justify-center">
                              <UserCheck className="h-6 w-6 text-[#17b3a6]" />
                            </div>
                            <div>
                              <p className="font-semibold">{selectedCustomer.contactName}</p>
                              <p className="text-sm text-muted-foreground">{selectedCustomer.phone}</p>
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="bg-muted/50 rounded-lg p-3 text-center">
                              <p className="text-lg font-bold text-[#17b3a6]">{formatCurrency(selectedCustomer.currentBalance)}</p>
                              <p className="text-xs text-muted-foreground">Balance</p>
                            </div>
                            <div className="bg-muted/50 rounded-lg p-3 text-center">
                              <p className="text-lg font-bold text-[#17b3a6]">{selectedCustomer.loyaltyPoints || 0}</p>
                              <p className="text-xs text-muted-foreground">Points</p>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          <div className="relative">
                            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                            <Input
                              placeholder="Search customer..."
                              className="pl-10"
                              value={customerSearch}
                              onChange={(e) => setCustomerSearch(e.target.value)}
                              data-testid="input-customer-search"
                            />
                          </div>
                          {filteredCustomers.length > 0 && (
                            <div className="border rounded-lg divide-y">
                              {filteredCustomers.map((customer) => (
                                <button
                                  key={customer.id}
                                  className="w-full flex items-center gap-3 p-3 hover:bg-muted text-left"
                                  onClick={() => {
                                    setSelectedCustomer(customer);
                                    setCustomerSearch("");
                                  }}
                                  data-testid={`customer-option-${customer.id}`}
                                >
                                  <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center">
                                    <Users className="h-4 w-4" />
                                  </div>
                                  <div>
                                    <p className="font-medium">{customer.contactName}</p>
                                    <p className="text-xs text-muted-foreground">{customer.phone}</p>
                                  </div>
                                </button>
                              ))}
                            </div>
                          )}
                          <p className="text-xs text-muted-foreground text-center">
                            Or continue as walk-in customer
                          </p>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-lg flex items-center gap-2">
                          <ShoppingCart className="h-5 w-5" />
                          Cart ({cart.length})
                        </CardTitle>
                        {cart.length > 0 && (
                          <Button variant="ghost" size="sm" onClick={clearCart}>
                            Clear
                          </Button>
                        )}
                      </div>
                    </CardHeader>
                    <CardContent>
                      {cart.length === 0 ? (
                        <p className="text-center text-muted-foreground py-8">
                          Cart is empty
                        </p>
                      ) : (
                        <div className="space-y-4">
                          <ScrollArea className="h-48">
                            <div className="space-y-2">
                              {cart.map((item) => (
                                <div 
                                  key={item.id}
                                  className="flex items-center justify-between p-2 border rounded-lg"
                                  data-testid={`cart-item-${item.id}`}
                                >
                                  <div>
                                    <p className="font-medium">{item.name}</p>
                                    <p className="text-xs text-muted-foreground">
                                      {item.weight 
                                        ? `${item.weight} lbs @ ${formatCurrency(item.unitPrice)}/lb`
                                        : `${item.quantity} × ${formatCurrency(item.unitPrice)}`
                                      }
                                    </p>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <span className="font-semibold">{formatCurrency(item.subtotal)}</span>
                                    <Button 
                                      size="icon" 
                                      variant="ghost"
                                      onClick={() => removeFromCart(item.id)}
                                      data-testid={`button-remove-${item.id}`}
                                    >
                                      <Trash2 className="h-4 w-4 text-red-500" />
                                    </Button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </ScrollArea>

                          <div className="border-t pt-4 space-y-2">
                            <div className="flex justify-between text-sm">
                              <span>Subtotal</span>
                              <span>{formatCurrency(cartTotals.subtotal)}</span>
                            </div>
                            <div className="flex justify-between text-sm">
                              <span>Tax ({taxRatePercent.toFixed(2)}%)</span>
                              <span>{formatCurrency(cartTotals.tax)}</span>
                            </div>
                            <div className="flex justify-between font-bold text-lg">
                              <span>Total</span>
                              <span className="text-[#17b3a6]" data-testid="text-cart-total">
                                {formatCurrency(cartTotals.total)}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-lg flex items-center gap-2">
                        <CreditCard className="h-5 w-5" />
                        Payment
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="grid grid-cols-3 gap-2">
                        {PAYMENT_METHODS.map((method) => (
                          <Button
                            key={method.id}
                            variant={selectedPayment === method.id ? "default" : "outline"}
                            className={`min-h-[48px] flex-1 ${selectedPayment === method.id ? "bg-[#1d3f63]" : ""}`}
                            onClick={() => setSelectedPayment(method.id)}
                            data-testid={`payment-${method.id}`}
                          >
                            <method.icon className="h-4 w-4 mr-2" />
                            {method.name}
                          </Button>
                        ))}
                      </div>

                      <Button
                        className="w-full bg-[#17b3a6] hover:bg-[#0e8f84] text-white h-12 text-lg"
                        disabled={cart.length === 0 || createTransactionMutation.isPending}
                        onClick={handleCheckout}
                        data-testid="button-checkout"
                      >
                        {createTransactionMutation.isPending ? (
                          "Processing..."
                        ) : (
                          <>
                            <CheckCircle2 className="h-5 w-5 mr-2" />
                            Complete Sale
                          </>
                        )}
                      </Button>
                    </CardContent>
                  </Card>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="orders">
              <OrdersPanel storeId={storeId} onChanged={refreshMoney} />
            </TabsContent>

            <TabsContent value="drawer" className="space-y-6">
              {!shiftOpen && (
                <p className="rounded-lg border bg-muted/50 p-4 text-sm" data-testid="text-no-shift">
                  No shift is open, so there is no drawer to count. Press Start Shift to begin one.
                </p>
              )}
              <div className="grid md:grid-cols-2 gap-6">
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <Banknote className="h-5 w-5" />
                      Cash Drawer Status
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                      <div className="bg-muted/50 rounded-lg p-4 text-center">
                        <p className="text-2xl font-bold text-[#17b3a6]" data-testid="text-opening-cash">
                          {formatCurrency(Number(currentShift?.openingCash) || 0)}
                        </p>
                        <p className="text-sm text-muted-foreground">Opening Cash</p>
                      </div>
                      <div className="bg-muted/50 rounded-lg p-4 text-center">
                        <p className="text-2xl font-bold text-emerald-500" data-testid="text-expected-cash">
                          {formatCurrency(expectedCash)}
                        </p>
                        <p className="text-sm text-muted-foreground">Expected Cash</p>
                      </div>
                    </div>

                    <div className="border-t pt-4">
                      <h4 className="font-semibold mb-3">Shift Summary</h4>
                      <div className="space-y-2">
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Cash in</span>
                          <span className="font-medium" data-testid="text-cash-in">{formatCurrency(drawer?.cashIn || 0)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Cash refunds</span>
                          <span className="font-medium" data-testid="text-cash-out">{formatCurrency(0 - (drawer?.cashOut || 0))}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Card payments</span>
                          <span className="font-medium">{formatCurrency(drawer?.cardIn || 0)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">Card refunds</span>
                          <span className="font-medium">{formatCurrency(0 - (drawer?.cardOut || 0))}</span>
                        </div>
                        <div className="flex justify-between font-bold border-t pt-2">
                          <span>Money taken this shift</span>
                          <span className="text-[#17b3a6]">
                            {formatCurrency((drawer?.cashIn || 0) + (drawer?.cardIn || 0) - (drawer?.cashOut || 0) - (drawer?.cardOut || 0))}
                          </span>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <Calculator className="h-5 w-5" />
                      Cash Count
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-2 gap-3">
                      {[
                        { label: "$100", key: "hundreds", value: 100 },
                        { label: "$50", key: "fifties", value: 50 },
                        { label: "$20", key: "twenties", value: 20 },
                        { label: "$10", key: "tens", value: 10 },
                        { label: "$5", key: "fives", value: 5 },
                        { label: "$1", key: "ones", value: 1 },
                        { label: "25\u00a2", key: "quarters", value: 0.25 },
                        { label: "10\u00a2", key: "dimes", value: 0.1 },
                        { label: "5\u00a2", key: "nickels", value: 0.05 },
                        { label: "1\u00a2", key: "pennies", value: 0.01 },
                      ].map((denom) => (
                        <div key={denom.key} className="flex items-center gap-2">
                          <Label className="w-12">{denom.label}</Label>
                          <Input
                            type="number"
                            min="0"
                            value={(cashBreakdown as any)[denom.key]}
                            onChange={(e) => setCashBreakdown(prev => ({ 
                              ...prev, 
                              [denom.key]: parseInt(e.target.value) || 0 
                            }))}
                            className="w-20"
                            data-testid={`input-cash-${denom.key}`}
                          />
                          <span className="text-sm text-muted-foreground">
                            = {formatCurrency((cashBreakdown as any)[denom.key] * denom.value)}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="border-t pt-4">
                      <div className="flex justify-between items-center">
                        <span className="font-semibold">Counted Total</span>
                        <span className="text-2xl font-bold text-[#17b3a6]" data-testid="text-counted-total">
                          {formatCurrency(calculateCashTotal())}
                        </span>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <AlertCircle className="h-5 w-5" />
                    Variance Report
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid md:grid-cols-3 gap-4">
                    <div className="bg-muted/50 rounded-lg p-4 text-center">
                      <p className="text-xl font-bold">
                        {formatCurrency(expectedCash)}
                      </p>
                      <p className="text-sm text-muted-foreground">Expected</p>
                    </div>
                    <div className="bg-muted/50 rounded-lg p-4 text-center">
                      <p className="text-xl font-bold">{formatCurrency(calculateCashTotal())}</p>
                      <p className="text-sm text-muted-foreground">Counted</p>
                    </div>
                    <div className={`rounded-lg p-4 text-center ${
                      cashVariance >= 0
                        ? "bg-emerald-500/10"
                        : "bg-red-500/10"
                    }`}>
                      <p className={`text-xl font-bold ${
                        cashVariance >= 0
                          ? "text-emerald-500"
                          : "text-red-500"
                      }`} data-testid="text-variance">
                        {formatCurrency(
                          cashVariance
                        )}
                      </p>
                      <p className="text-sm text-muted-foreground">Variance</p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="summary" className="space-y-6">
              <div className="grid md:grid-cols-4 gap-4">
                <Card>
                  <CardContent className="pt-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm text-muted-foreground">Total Sales</p>
                        <p className="text-2xl font-bold text-[#17b3a6]" data-testid="text-total-sales">
                          {formatCurrency((dailySummary as any)?.totalSales || 0)}
                        </p>
                      </div>
                      <div className="h-12 w-12 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                        <DollarSign className="h-6 w-6 text-emerald-500" />
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardContent className="pt-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm text-muted-foreground">Transactions</p>
                        <p className="text-2xl font-bold" data-testid="text-transaction-count">
                          {(dailySummary as any)?.transactionCount || 0}
                        </p>
                      </div>
                      <div className="h-12 w-12 rounded-lg bg-blue-500/10 flex items-center justify-center">
                        <Receipt className="h-6 w-6 text-blue-500" />
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardContent className="pt-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm text-muted-foreground">Avg Ticket</p>
                        <p className="text-2xl font-bold" data-testid="text-avg-ticket">
                          {formatCurrency((dailySummary as any)?.avgTicket || 0)}
                        </p>
                      </div>
                      <div className="h-12 w-12 rounded-lg bg-purple-500/10 flex items-center justify-center">
                        <TrendingUp className="h-6 w-6 text-purple-500" />
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardContent className="pt-6">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm text-muted-foreground">Total Weight</p>
                        <p className="text-2xl font-bold" data-testid="text-total-weight">
                          {(dailySummary as any)?.totalWeight || 0} lbs
                        </p>
                      </div>
                      <div className="h-12 w-12 rounded-lg bg-[#17b3a6]/10 flex items-center justify-center">
                        <Scale className="h-6 w-6 text-[#17b3a6]" />
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>

              <div className="grid md:grid-cols-2 gap-6">
                <Card>
                  <CardHeader>
                    <CardTitle>Hourly Revenue</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="h-64">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={hourlyData}>
                          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                          <XAxis dataKey="hour" stroke="hsl(var(--muted-foreground))" fontSize={12} />
                          <YAxis stroke="hsl(var(--muted-foreground))" fontSize={12} />
                          <RechartsTooltip 
                            contentStyle={{ 
                              backgroundColor: 'hsl(var(--card))', 
                              border: '1px solid hsl(var(--border))',
                              borderRadius: '8px' 
                            }}
                          />
                          <Bar dataKey="revenue" fill="#17b3a6" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Payment Methods</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="h-64">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={paymentBreakdown.filter((p) => p.value > 0)}
                            dataKey="value"
                            nameKey="name"
                            cx="50%"
                            cy="50%"
                            outerRadius={80}
                            label={({ name, value }) => `${name}: ${value}%`}
                          >
                            {paymentBreakdown.filter((p) => p.value > 0).map((entry, index) => (
                              <Cell key={`cell-${index}`} fill={entry.color} />
                            ))}
                          </Pie>
                          <Legend />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle>Top Services</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {serviceBreakdown.map((service, index) => (
                      <div key={service.name} className="flex items-center justify-between p-3 border rounded-lg" data-testid={`service-row-${index}`}>
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-10 rounded-lg bg-muted flex items-center justify-center">
                            <span className="font-bold text-[#17b3a6]">#{index + 1}</span>
                          </div>
                          <div>
                            <p className="font-semibold">{service.name}</p>
                            <p className="text-sm text-muted-foreground">{service.count} orders</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="font-bold text-[#17b3a6]">{formatCurrency(service.revenue)}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="customers" className="space-y-6">
              <Card>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardTitle className="flex items-center gap-2">
                      <Users className="h-5 w-5" />
                      Customer Lookup
                    </CardTitle>
                    <Button className="bg-[#1d3f63] hover:bg-[#1d3f63]" data-testid="button-add-customer">
                      <Plus className="h-4 w-4 mr-2" />
                      Add Customer
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="relative mb-6">
                    <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder="Search by name, phone, or email..."
                      className="pl-10"
                      data-testid="input-customer-lookup"
                    />
                  </div>

                  <div className="space-y-4">
                    {(customers as Customer[]).slice(0, 10).map((customer) => (
                      <div 
                        key={customer.id}
                        className="flex items-center justify-between p-4 border rounded-lg hover-elevate cursor-pointer"
                        data-testid={`customer-row-${customer.id}`}
                      >
                        <div className="flex items-center gap-4">
                          <div className="h-12 w-12 rounded-full bg-[#1d3f63] flex items-center justify-center">
                            <span className="text-lg font-bold text-[#17b3a6]">
                              {customer.contactName?.charAt(0) || "?"}
                            </span>
                          </div>
                          <div>
                            <p className="font-semibold">{customer.contactName}</p>
                            <p className="text-sm text-muted-foreground">{customer.phone}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-6">
                          <div className="text-center">
                            <p className="font-bold">{formatCurrency(customer.currentBalance)}</p>
                            <p className="text-xs text-muted-foreground">Balance</p>
                          </div>
                          <div className="text-center">
                            <p className="font-bold flex items-center gap-1">
                              <Star className="h-4 w-4 text-[#17b3a6]" />
                              {customer.loyaltyPoints || 0}
                            </p>
                            <p className="text-xs text-muted-foreground">Points</p>
                          </div>
                          <Button variant="ghost" size="icon">
                            <ChevronRight className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                    {customersError && (
                      <div className="text-center py-12 space-y-3">
                        <p className="font-medium">Couldn't load customers</p>
                        <p className="text-sm text-muted-foreground">The server didn't answer — your customer list may not be empty.</p>
                        <Button variant="outline" onClick={() => refetchCustomers()}>Retry</Button>
                      </div>
                    )}
                    {!customersError && (customers as Customer[]).length === 0 && (
                      <p className="text-center text-muted-foreground py-12">
                        No customers found. Add your first customer to get started.
                      </p>
                    )}
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="wdf-pricing" className="space-y-6">
              <div className="grid lg:grid-cols-2 gap-6">
                <WdfPricingCalculator 
                  onAddToCart={(result: CalculationResult) => {
                    const newItem = {
                      id: `wdf-${Date.now()}`,
                      serviceId: "wash_dry_fold",
                      name: `Wash & Fold (${result.weight} lbs)`,
                      quantity: 1,
                      weight: result.weight,
                      unitPrice: result.subtotal / result.weight,
                      unit: "lb",
                      subtotal: result.total,
                    };
                    setCart(prev => [...prev, newItem]);
                    setActiveTab("register");
                    toast({ title: "Added to cart", description: `WDF order for ${result.weight} lbs added` });
                  }}
                />
                
                <Card className="bg-card border shadow-sm overflow-hidden">
                  <div className="h-1 bg-[#17b3a6]" />
                  <CardHeader>
                    <CardTitle className="flex items-center gap-3">
                      <div className="h-10 w-10 rounded-lg bg-[#1d3f63] flex items-center justify-center">
                        <TrendingUp className="h-5 w-5 text-[#17b3a6]" />
                      </div>
                      <div>
                        <span className="text-lg font-bold">Pricing Insights</span>
                        <p className="text-sm text-muted-foreground font-normal">Volume discount effectiveness</p>
                      </div>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    <div className="grid grid-cols-2 gap-4">
                      <div className="bg-muted/50 rounded-lg p-4 text-center">
                        <p className="text-2xl font-bold text-[#17b3a6]" data-testid="text-avg-order-weight">18.5</p>
                        <p className="text-xs text-muted-foreground">Avg Order Weight (lbs)</p>
                      </div>
                      <div className="bg-muted/50 rounded-lg p-4 text-center">
                        <p className="text-2xl font-bold text-green-600" data-testid="text-discount-orders">42%</p>
                        <p className="text-xs text-muted-foreground">Orders with Discounts</p>
                      </div>
                      <div className="bg-muted/50 rounded-lg p-4 text-center">
                        <p className="text-2xl font-bold text-[#17b3a6]" data-testid="text-effective-rate">$1.72</p>
                        <p className="text-xs text-muted-foreground">Effective Rate/lb</p>
                      </div>
                      <div className="bg-muted/50 rounded-lg p-4 text-center">
                        <p className="text-2xl font-bold text-blue-600" data-testid="text-express-orders">15%</p>
                        <p className="text-xs text-muted-foreground">Express Service</p>
                      </div>
                    </div>
                    
                    <div className="border rounded-lg p-4">
                      <h4 className="font-semibold mb-3">Weight Distribution</h4>
                      <div className="space-y-3">
                        <div>
                          <div className="flex justify-between text-sm mb-1">
                            <span>0-10 lbs</span>
                            <span className="font-medium">35%</span>
                          </div>
                          <div className="h-2 bg-muted rounded-full overflow-hidden">
                            <div className="h-full bg-[#17b3a6] rounded-full" style={{ width: '35%' }} />
                          </div>
                        </div>
                        <div>
                          <div className="flex justify-between text-sm mb-1">
                            <span>11-25 lbs</span>
                            <span className="font-medium">45%</span>
                          </div>
                          <div className="h-2 bg-muted rounded-full overflow-hidden">
                            <div className="h-full bg-[#17b3a6] rounded-full" style={{ width: '45%' }} />
                          </div>
                        </div>
                        <div>
                          <div className="flex justify-between text-sm mb-1">
                            <span>26+ lbs</span>
                            <span className="font-medium">20%</span>
                          </div>
                          <div className="h-2 bg-muted rounded-full overflow-hidden">
                            <div className="h-full bg-[#17b3a6] rounded-full" style={{ width: '20%' }} />
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="border rounded-lg p-4">
                      <h4 className="font-semibold mb-3">Popular Add-ons</h4>
                      <div className="space-y-2">
                        <div className="flex justify-between text-sm">
                          <span>Stain Treatment</span>
                          <span className="font-medium text-green-600">+28%</span>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span>Fabric Softener</span>
                          <span className="font-medium text-green-600">+62%</span>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span>Premium Folding</span>
                          <span className="font-medium text-green-600">+18%</span>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>
            </TabsContent>

            <TabsContent value="subscriptions" className="space-y-6">
              <WdfSubscriptionManager 
                customerId={selectedCustomer?.id}
              />
            </TabsContent>

            <TabsContent value="settings" className="space-y-6">
              <WdfPricingConfig laundromatId={storeId || undefined} />
            </TabsContent>
          </Tabs>
        </div>
      </div>

      <Dialog open={showStartShiftDialog} onOpenChange={setShowStartShiftDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Start New Shift</DialogTitle>
            <DialogDescription>
              Enter your opening cash drawer amount to begin your shift.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Opening Cash Amount</Label>
              <div className="relative">
                <DollarSign className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  type="number"
                  placeholder="0.00"
                  className="pl-10"
                  value={openingCash}
                  onChange={(e) => setOpeningCash(e.target.value)}
                  data-testid="input-opening-cash"
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowStartShiftDialog(false)}>
              Cancel
            </Button>
            <Button 
              className="bg-[#1d3f63] hover:bg-[#1d3f63]"
              onClick={() => startShiftMutation.mutate({ openingCash: parseFloat(openingCash) })}
              disabled={!openingCash || startShiftMutation.isPending}
              data-testid="button-confirm-start-shift"
            >
              Start Shift
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showEndShiftDialog} onOpenChange={setShowEndShiftDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>End Shift</DialogTitle>
            <DialogDescription>
              Count your cash drawer and confirm the closing amount.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label>Closing Cash Amount</Label>
              <div className="relative">
                <DollarSign className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  type="number"
                  placeholder="0.00"
                  className="pl-10"
                  value={closingCash}
                  onChange={(e) => setClosingCash(e.target.value)}
                  data-testid="input-closing-cash"
                />
              </div>
            </div>
            <div className="bg-muted/50 rounded-lg p-3">
              <p className="text-sm text-muted-foreground">Expected: {formatCurrency(expectedCash)}</p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowEndShiftDialog(false)}>
              Cancel
            </Button>
            <Button 
              className="bg-[#1d3f63] hover:bg-[#1d3f63]"
              onClick={() => endShiftMutation.mutate({ 
                closingCash: parseFloat(closingCash), 
                cashBreakdown 
              })}
              disabled={!closingCash || endShiftMutation.isPending}
              data-testid="button-confirm-end-shift"
            >
              End Shift
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <WeightKeypad
        open={!!keypadService}
        serviceName={keypadService?.name || ""}
        initialValue={keypadService ? weightInput[keypadService.id] || "" : ""}
        onClose={() => setKeypadService(null)}
        onConfirm={(w) => {
          if (keypadService) {
            addToCart(keypadService, parseFloat(w));
          }
          setKeypadService(null);
        }}
      />

      <Dialog open={showCardDialog} onOpenChange={(open) => { if (!open) handleCardCancel(); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CreditCard className="h-5 w-5 text-[#17b3a6]" />
              Card Payment
            </DialogTitle>
          </DialogHeader>
          {cardTransaction && (
            <CardPaymentForm
              transactionId={cardTransaction.id}
              total={Number(cardTransaction.total)}
              onPaid={handleCardPaid}
              onCancel={handleCardCancel}
            />
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={showReceiptDialog} onOpenChange={setShowReceiptDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-emerald-500" />
              Transaction Complete
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {lastTransaction && (
              <div className="border rounded-lg p-4 space-y-3 receipt-print-area">
                <div className="text-center border-b pb-3">
                  <p className="font-bold">{lastTransaction.storeName || "WashBizPro"}</p>
                  <p className="text-sm text-muted-foreground">{lastTransaction.transactionNumber}</p>
                </div>
                <div className="space-y-1 text-sm">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span>{formatCurrency(lastTransaction.subtotal)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Tax</span>
                    <span>{formatCurrency(lastTransaction.tax)}</span>
                  </div>
                  <div className="flex justify-between font-bold border-t pt-2">
                    <span>Total</span>
                    <span>{formatCurrency(lastTransaction.total)}</span>
                  </div>
                </div>
                <div className="text-center text-sm text-muted-foreground pt-2 border-t">
                  <p>{new Date().toLocaleString()}</p>
                  <p>Thank you for your business!</p>
                </div>
              </div>
            )}
          </div>
          <DialogFooter className="flex-col gap-2">
            <Button
              className="w-full"
              variant="outline"
              onClick={() => window.print()}
              data-testid="button-print-receipt"
            >
              <Printer className="h-4 w-4 mr-2" />
              Print Receipt
            </Button>
            <Button 
              className="w-full bg-[#1d3f63] hover:bg-[#1d3f63]"
              onClick={() => setShowReceiptDialog(false)}
              data-testid="button-new-transaction"
            >
              New Transaction
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}