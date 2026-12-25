import { QueryClient, QueryFunction } from "@tanstack/react-query";
import { getFirebaseIdToken } from "@/lib/firebase";

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    throw new Error(`${res.status}: ${text}`);
  }
}

async function buildAuthHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const token = await getFirebaseIdToken();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(extra || {}),
  };
}

/**
 * Plain fetch with the operator's sign-in attached (Firebase ID token and the
 * session cookie). For screens that read the Response themselves.
 */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = await buildAuthHeaders((init.headers as Record<string, string> | undefined) || undefined);
  return fetch(input, { ...init, headers, credentials: "include" });
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
): Promise<Response>;
export async function apiRequest(
  url: string,
  init: { method: string; body?: string; headers?: Record<string, string> },
): Promise<any>;
export async function apiRequest(
  methodOrUrl: string,
  urlOrInit: string | { method: string; body?: string; headers?: Record<string, string> },
  data?: unknown | undefined,
): Promise<Response> {
  // Fetch-style overload: apiRequest("/api/...", { method, body })
  if (typeof urlOrInit === "object") {
    const headers = await buildAuthHeaders({
      ...(urlOrInit.body ? { "Content-Type": "application/json" } : {}),
      ...(urlOrInit.headers || {}),
    });
    const res = await fetch(methodOrUrl, {
      method: urlOrInit.method,
      headers,
      body: urlOrInit.body,
      credentials: "include",
    });
    await throwIfResNotOk(res);
    // Callers expect the parsed body (the monolith's copy returned the raw
    // Response, which silently emptied every receipt/dialog fed by it).
    const contentType = res.headers.get("content-type") || "";
    return contentType.includes("application/json") ? res.json() : res;
  }
  const method = methodOrUrl;
  const url = urlOrInit;
  const headers = await buildAuthHeaders(data ? { "Content-Type": "application/json" } : undefined);
  const res = await fetch(url, {
    method,
    headers,
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const headers = await buildAuthHeaders();
    const res = await fetch(queryKey.join("/") as string, {
      headers,
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: 5 * 60 * 1000, // 5 minutes - balance freshness vs performance
      gcTime: 30 * 60 * 1000, // 30 minutes garbage collection
      retry: false,
      networkMode: "offlineFirst", // Use cache first, then network
    },
    mutations: {
      retry: false,
      networkMode: "always",
    },
  },
});
