import { QueryClientProvider } from "@tanstack/react-query";
import { HelmetProvider } from "react-helmet-async";
import { Switch, Route, Redirect } from "wouter";
import { queryClient } from "@/lib/queryClient";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";
import PosLanding from "@/pages/landing/pos-landing";
import PosSuite from "@/pages/pos-suite";
import POSCommandCenter from "@/pages/pos-command-center";
import LaundryOrderPortal from "@/pages/laundry-order-portal";
import Login from "@/pages/login";
import Signup from "@/pages/signup";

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
            <Route path="/pos-suite" component={PosSuite} />
            <Route path="/pos">
              <Redirect to="/pos-suite" />
            </Route>
            <Route path="/pos-command-center" component={POSCommandCenter} />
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
