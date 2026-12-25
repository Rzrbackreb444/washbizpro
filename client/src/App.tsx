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
import WebsiteBuilderPage from "@/pages/website-builder";
import PublicStorefrontPage from "@/pages/public-storefront";
import WdfFloorPage from "@/pages/wdf-floor";
import DriverDispatchPage from "@/pages/driver-dispatch";
import PublicDemoPage from "@/pages/public-demo";
import Login from "@/pages/login";
import Signup from "@/pages/signup";
import Onboarding from "@/pages/onboarding";
import Upgrade from "@/pages/upgrade";
import Equipment from "@/pages/equipment";
import Wdf from "@/pages/wdf";
import Customers from "@/pages/customers";
import StoreSettings from "@/pages/settings";
import TrackOrderPage from "@/pages/track-order";
import FloorLoadPage from "@/pages/floor-load";
import PricingIntelligencePage from "@/pages/pricing-intelligence";
import MyOrderPage from "@/pages/my-order";
import BagsClaimsPage from "@/pages/bags-claims";
import StorePlannerPage from "@/pages/store-planner";
import ContentStudioPage from "@/pages/content-studio";
import OperationsHubPage from "@/pages/operations-hub";
import KioskPage from "@/pages/kiosk";
import AdStudioPage from "@/pages/ad-studio";
import DashboardPage from "@/pages/dashboard";
import DealSimulatorPage from "@/pages/deal-simulator";
import { ErrorBoundary } from "@/components/premium/ErrorBoundary";
import { OfflineIndicator } from "@/components/premium/OfflineIndicator";
import IndustrialTheme from "@/components/industrial/IndustrialTheme";

export default function App() {
  return (
    <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <IndustrialTheme />
          <OfflineIndicator />
          <ErrorBoundary variant="page">
          <Switch>
            <Route path="/" component={PosLanding} />
            <Route path="/pos-landing" component={PosLanding} />
            <Route path="/demo" component={PublicDemoPage} />
            <Route path="/login" component={Login} />
            <Route path="/signup" component={Signup} />
            <Route path="/site/:slugOrId" component={PublicStorefrontPage} />
            <Route path="/laundry-order" component={LaundryOrderPortal} />
            <Route path="/my-order/:id" component={MyOrderPage} />
            <Route path="/bags">
              <RequireAuth>
                <BagsClaimsPage />
              </RequireAuth>
            </Route>
            <Route path="/kiosk" component={KioskPage} />
            <Route path="/ops-hub">
              <RequireAuth>
                <OperationsHubPage />
              </RequireAuth>
            </Route>
            <Route path="/dashboard">
              <RequireAuth>
                <DashboardPage />
              </RequireAuth>
            </Route>
            <Route path="/deal-simulator">
              <RequireAuth>
                <DealSimulatorPage />
              </RequireAuth>
            </Route>
            <Route path="/ad-studio">
              <RequireAuth>
                <AdStudioPage />
              </RequireAuth>
            </Route>
            <Route path="/content">
              <RequireAuth>
                <ContentStudioPage />
              </RequireAuth>
            </Route>
            <Route path="/store-planner">
              <RequireAuth>
                <StorePlannerPage />
              </RequireAuth>
            </Route>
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
            <Route path="/wdf-floor">
              <RequireAuth>
                <WdfFloorPage />
              </RequireAuth>
            </Route>
            <Route path="/driver-dispatch">
              <RequireAuth>
                <DriverDispatchPage />
              </RequireAuth>
            </Route>
            <Route path="/website-builder">
              <RequireAuth>
                <WebsiteBuilderPage />
              </RequireAuth>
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
            <Route path="/floor-load">
              <RequireAuth>
                <FloorLoadPage />
              </RequireAuth>
            </Route>
            <Route path="/pricing-intelligence">
              <RequireAuth>
                <PricingIntelligencePage />
              </RequireAuth>
            </Route>
            {/* Public customer tracking — token-gated, no login */}
            <Route path="/track/:token" component={TrackOrderPage} />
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
            <Route>
              <Redirect to="/" />
            </Route>
          </Switch>
          </ErrorBoundary>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </HelmetProvider>
  );
}
