import { QueryClientProvider } from "@tanstack/react-query";
import { HelmetProvider } from "react-helmet-async";
import { Switch, Route, Redirect } from "wouter";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";
import RequireAuth from "@/components/RequireAuth";
import PosLanding from "@/pages/landing/pos-landing";
import PosSuite from "@/pages/pos-suite";
import POSCommandCenter from "@/pages/pos-command-center";
import LaundryOrderPortal from "@/pages/laundry-order-portal";
import Login from "@/pages/login";
import Signup from "@/pages/signup";
import Onboarding from "@/pages/onboarding";
import Upgrade from "@/pages/upgrade";
import Equipment from "@/pages/equipment";
import Wdf from "@/pages/wdf";
import Customers from "@/pages/customers";
import StoreSettings from "@/pages/settings";

export default function App() {
  return (
    <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Switch>
            <Route path="/" component={PosLanding} />
            <Route path="/pos-landing" component={PosLanding} />
            <Route path="/login" component={Login} />
            <Route path="/signup" component={Signup} />
            <Route path="/onboarding">
              <RequireAuth>
                <Onboarding />
              </RequireAuth>
            </Route>
            <Route path="/upgrade">
              <RequireAuth>
                <Upgrade />
              </RequireAuth>
            </Route>
            <Route path="/pos-suite">
              <RequireAuth>
                <PosSuite />
              </RequireAuth>
            </Route>
            <Route path="/pos">
              <Redirect to="/pos-suite" />
            </Route>
            <Route path="/pos-command-center">
              <RequireAuth>
                <POSCommandCenter />
              </RequireAuth>
            </Route>
            <Route path="/equipment">
              <RequireAuth>
                <Equipment />
              </RequireAuth>
            </Route>
            <Route path="/wdf">
              <RequireAuth>
                <Wdf />
              </RequireAuth>
            </Route>
            <Route path="/customers">
              <RequireAuth>
                <Customers />
              </RequireAuth>
            </Route>
            <Route path="/settings">
              <RequireAuth>
                <StoreSettings />
              </RequireAuth>
            </Route>
            <Route path="/laundry-order" component={LaundryOrderPortal} />
            <Route>
              <Redirect to="/" />
            </Route>
          </Switch>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </HelmetProvider>
  );
}
