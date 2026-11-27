import "@mantine/core/styles.css";

import { createTheme, MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { bridgeClient } from "./api/client";
import { BridgeProvider } from "./api/hooks";
import { bridgeToken } from "./api/token";
import { router } from "./app/router";

/** The nonce the bridge gives the page's own style elements (its
 * Content-Security-Policy allows no others). */
function styleNonce(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content ?? "";
}

const token = bridgeToken();
const queries = new QueryClient({
  // A refused call is not retried; a lost connection twice.
  defaultOptions: { queries: { retry: (count, error) => (error as { status?: number }).status === 0 && count < 2 } },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MantineProvider theme={createTheme({})} getStyleNonce={styleNonce} defaultColorScheme="auto">
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient(token), token }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>
  </StrictMode>,
);
