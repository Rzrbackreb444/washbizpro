import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getQueryFn } from "@/lib/queryClient";
import { DEMAND_DAYS, DEMAND_SLOTS } from "@shared/ops";

interface Props {
  storeId: string;
  unit: { laborCostPerLb: number; utilityCostPerLb: number; totalCostPerLb: number };
  currentRate: number;
  band: { low: number; median: number; high: number };
}

const money = (v: number) => `$${v.toFixed(2)}`;

/** Cost, price position and demand, drawn only from this store's figures and the published benchmark band. */
export default function PricingCharts({ storeId, unit, currentRate, band }: Props) {
  const demand = useQuery<any>({
    queryKey: [`/api/ops/demand?storeId=${encodeURIComponent(storeId)}&days=90&tzOffset=${new Date().getTimezoneOffset()}`],
    queryFn: getQueryFn({ on401: "returnNull" }),
    enabled: !!storeId,
    retry: false,
  });
  const other = Math.max(0, unit.totalCostPerLb - unit.laborCostPerLb - unit.utilityCostPerLb);
  const costs = [
    { name: "Labor", value: unit.laborCostPerLb },
    { name: "Utilities", value: unit.utilityCostPerLb },
    { name: "Other", value: Math.round(other * 100) / 100 },
  ];
  const rates = [
    { name: "Your cost", value: unit.totalCostPerLb, color: "#94a3b8" },
    { name: "Your price", value: currentRate, color: "#B87333" },
    { name: "Benchmark low", value: band.low, color: "#cbd5e1" },
    { name: "Median", value: band.median, color: "#64748b" },
    { name: "High", value: band.high, color: "#C8A661" },
  ];
  const grid = demand.data;

  const chart = (data: Array<{ name: string; value: number; color?: string }>) => (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data}>
        <CartesianGrid vertical={false} stroke="#2A2F35" />
        <XAxis dataKey="name" tick={{ fontSize: 11 }} interval={0} />
        <YAxis tick={{ fontSize: 11 }} tickFormatter={money} width={48} />
        <Tooltip formatter={(v: number) => [money(v), "Per lb"]} />
        <Bar dataKey="value" radius={[3, 3, 0, 0]}>
          {data.map((d) => (
            <Cell key={d.name} fill={d.color || "#B87333"} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );

  return (
    <div className="grid gap-4 md:grid-cols-2" data-testid="pricing-charts">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">What a pound costs you</CardTitle>
        </CardHeader>
        <CardContent className="h-52 pl-0">{chart(costs)}</CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Where your price sits</CardTitle>
        </CardHeader>
        <CardContent className="h-52 pl-0">{chart(rates)}</CardContent>
      </Card>
      <Card className="md:col-span-2">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">When orders came in, last 90 days</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {!grid || !grid.total ? (
            <p className="text-sm text-muted-foreground">No wash and fold orders in this period yet.</p>
          ) : (
            <table className="w-full min-w-[28rem] border-separate border-spacing-1 text-center text-xs">
              <thead>
                <tr>
                  <th />
                  {DEMAND_SLOTS.map((s) => (
                    <th key={s} className="font-medium">
                      {s}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {DEMAND_DAYS.map((day, d) => (
                  <tr key={day}>
                    <th className="pr-2 text-left font-medium">{day}</th>
                    {grid.cells[d].map((cell: { orders: number; pounds: number }, s: number) => {
                      const heat = grid.busiest ? cell.orders / grid.busiest : 0;
                      return (
                        <td
                          key={s}
                          title={`${cell.orders} orders, ${cell.pounds} lb`}
                          className="rounded py-2 tabular-nums"
                          style={{ backgroundColor: `rgba(184,115,51,${0.08 + heat * 0.85})`, color: heat > 0.55 ? "#0b0c0e" : "#f5f5f5" }}
                        >
                          {cell.orders}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
