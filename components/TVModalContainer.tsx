import React, {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  useCallback,
} from "react";
import { View, StyleSheet } from "react-native";

interface ModalEntry {
  id: string;
  node: React.ReactNode;
}

interface ModalPortalContextValue {
  setEntry: (id: string, node: React.ReactNode | null) => void;
}

const ModalPortalContext = createContext<ModalPortalContextValue | null>(null);

export function ModalPortalProvider({ children }: { children: React.ReactNode }) {
  const [entries, setEntries] = useState<ModalEntry[]>([]);

  const setEntry = useCallback((id: string, node: React.ReactNode | null) => {
    setEntries((prev) => {
      const existingIndex = prev.findIndex((e) => e.id === id);
      if (node === null) {
        return existingIndex === -1 ? prev : prev.filter((e) => e.id !== id);
      }
      if (existingIndex !== -1) {
        // Update in place to preserve z-order and avoid remove+append churn
        return prev.map((e, idx) => (idx === existingIndex ? { ...e, node } : e));
      }
      return [...prev, { id, node }];
    });
  }, []);

  const value = useMemo(() => ({ setEntry }), [setEntry]);

  const hasOpenModal = entries.length > 0;

  return (
    <ModalPortalContext.Provider value={value}>
      <View style={styles.root}>
        <View
          testID="modal-portal-background"
          style={styles.root}
          importantForAccessibility={hasOpenModal ? "no-hide-descendants" : "auto"}
          accessibilityElementsHidden={hasOpenModal}
        >
          {children}
        </View>
        {hasOpenModal && (
          <View pointerEvents="box-none" style={styles.portalHost}>
            {entries.map((entry, idx) => {
              const isTop = idx === entries.length - 1;
              return (
                <View
                  key={entry.id}
                  testID={`modal-portal-entry-${idx}`}
                  pointerEvents="box-none"
                  style={StyleSheet.absoluteFill}
                  importantForAccessibility={isTop ? "auto" : "no-hide-descendants"}
                  accessibilityElementsHidden={!isTop}
                >
                  {entry.node}
                </View>
              );
            })}
          </View>
        )}
      </View>
    </ModalPortalContext.Provider>
  );
}

export interface TVModalContainerProps {
  visible: boolean;
  children: React.ReactNode;
}

/**
 * In-window modal overlay container.
 * Renders inside MainActivity's Window (above TVTabSidebar) via ModalPortalProvider
 * instead of spawning an Android Dialog window (<Modal>), ensuring all D-pad,
 * Select, Menu, and EditText-escape keys are delivered through MainActivity.dispatchKeyEvent.
 *
 * When rendered standalone without ModalPortalProvider (e.g. isolated unit tests),
 * falls back to rendering the overlay directly in-tree.
 */
export function TVModalContainer({
  visible,
  children,
}: TVModalContainerProps) {
  const portal = useContext(ModalPortalContext);
  const id = useId();

  useEffect(() => {
    if (!portal) return;
    portal.setEntry(id, visible ? children : null);
  }, [portal, id, visible, children]);

  useEffect(() => {
    if (!portal) return undefined;
    return () => {
      portal.setEntry(id, null);
    };
  }, [portal, id]);

  if (!visible) return null;

  // Inside ModalPortalProvider, content is rendered in the root portal overlay.
  if (portal) return null;

  // Standalone fallback for tests rendered without ModalPortalProvider.
  return <View style={styles.fallbackOverlay}>{children}</View>;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  portalHost: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 500,
    elevation: 500,
  },
  fallbackOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 500,
  },
});
