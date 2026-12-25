import { useLayoutEffect } from "react";
import { useLocation } from "wouter";

/** Pages a laundry's own customers see keep the colors the owner picked. */
const CUSTOMER_PAGES = /^\/(site|my-order|kiosk|laundry-order|track)(\/|$)/;

export default function IndustrialTheme() {
  const [location] = useLocation();
  useLayoutEffect(() => {
    const on = !CUSTOMER_PAGES.test(location);
    for (const name of ["industrial", "dark"]) document.documentElement.classList.toggle(name, on);
  }, [location]);
  return null;
}
