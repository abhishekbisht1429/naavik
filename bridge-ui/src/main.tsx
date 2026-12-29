import "@mantine/core/styles.css";
import "./ui/theme.css";

import { MantineProvider } from "@mantine/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { setNonce } from "get-nonce";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { bridgeClient } from "./api/client";
import { BridgeProvider } from "./api/hooks";
import { bridgeToken } from "./api/token";
import { router } from "./app/router";
import { appearanceManager } from "./ui/appearance";
import { styleNonce } from "./ui/nonce";
import { THEME } from "./ui/theme";

// The style element a modal makes to stop the page scrolling under it
// (react-remove-scroll, through Mantine) is given the page's nonce too.
setNonce(styleNonce());

const token = bridgeToken();
/** How long an answer is fresh enough to show again without asking. */
const SHOWN_AGAIN_MS = 15_000;

const queries = new QueryClient({
  // A refused call is not retried; a lost connection twice. An answer read
  // in the last SHOWN_AGAIN_MS is shown again as it is (a screen opened
  // again asks for nothing); older, it is asked for again. Live views
  // refresh on their own interval, and a change refreshes what it changed.
  defaultOptions: {
    queries: { retry: (count, error) => (error as { status?: number }).status === 0 && count < 2, staleTime: SHOWN_AGAIN_MS },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MantineProvider theme={THEME} getStyleNonce={styleNonce} colorSchemeManager={appearanceManager()} defaultColorScheme="dark">
      <QueryClientProvider client={queries}>
        <BridgeProvider bridge={{ client: bridgeClient(token), token }}>
          <RouterProvider router={router} />
        </BridgeProvider>
      </QueryClientProvider>
    </MantineProvider>
  </StrictMode>,
);
