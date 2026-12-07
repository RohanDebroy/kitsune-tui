import { createContext, useContext } from "react";

/** Extra content rows consumed by App chrome (mini-bar 4 incl. top border, watched banner 1) so screens can budget against the real available height. */
export const ChromeRowsContext = createContext(0);

export function useExtraChromeRows(): number {
  return useContext(ChromeRowsContext);
}
