import React from 'react';
import { View, Text, StyleSheet, Platform } from 'react-native';

interface Props {
  children: React.ReactNode;
  onError?: (error: Error, errorInfo: React.ErrorInfo) => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

const IFRAME_ID = 'rork-web-preview';

const webTargetOrigins = [
  'http://localhost:3000',
  'https://rorkai.com',
  'https://rork.app',
];

function isDevBuild(): boolean {
  return typeof __DEV__ !== 'undefined' && Boolean(__DEV__);
}

function resolveAllowedParentOrigin(referrer: string | undefined): string | null {
  if (!referrer) return null;
  try {
    const origin = new URL(referrer).origin;
    return webTargetOrigins.includes(origin) ? origin : null;
  } catch {
    return null;
  }
}

function sendErrorToIframeParent(error: any, errorInfo?: any) {
  if (Platform.OS !== 'web' || typeof window === 'undefined') {
    return;
  }

  const targetOrigin = resolveAllowedParentOrigin(
    typeof document !== 'undefined' ? document.referrer : undefined
  );
  if (!targetOrigin) {
    return;
  }

  const includeDetails = isDevBuild();
  const errorMessage = {
    type: 'ERROR',
    error: {
      message: includeDetails
        ? error?.message || error?.toString() || 'Unknown error'
        : 'An unexpected error occurred.',
      ...(includeDetails && error?.stack ? { stack: error.stack } : {}),
      ...(includeDetails && errorInfo?.componentStack
        ? { componentStack: errorInfo.componentStack }
        : {}),
      timestamp: new Date().toISOString(),
    },
    iframeId: IFRAME_ID,
  };

  try {
    window.parent?.postMessage(errorMessage, targetOrigin);
  } catch {
    // Never forward or recursively log raw errors when postMessage fails.
  }
}

if (Platform.OS === 'web' && typeof window !== 'undefined') {
  window.addEventListener(
    'error',
    (event) => {
      const errorDetails = event.error ?? {
        message: event.message ?? 'Unknown error',
        filename: event.filename ?? 'Unknown file',
        lineno: event.lineno ?? 'Unknown line',
        colno: event.colno ?? 'Unknown column',
      };
      sendErrorToIframeParent(errorDetails);
    },
    true
  );

  window.addEventListener(
    'unhandledrejection',
    (event) => {
      sendErrorToIframeParent(event.reason);
    },
    true
  );
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    sendErrorToIframeParent(error, errorInfo);
    if (this.props.onError) {
      this.props.onError(error, errorInfo);
    }
  }

  render() {
    if (this.state.hasError) {
      const showDetails = isDevBuild();

      if (Platform.OS === 'web') {
        const displayMessage = showDetails
          ? this.state.error?.message || 'An unexpected error occurred.'
          : 'An unexpected error occurred. Please try again.';
        return (
          <div style={{ padding: 40, fontFamily: 'sans-serif', color: '#f8fafc', backgroundColor: '#0f172a', minHeight: '100vh' }}>
            <h1 style={{ fontSize: 28, marginBottom: 12, color: '#ef4444' }}>Something went wrong</h1>
            <p style={{ fontSize: 16, color: '#94a3b8' }}>{displayMessage}</p>
            {showDetails && this.state.error?.stack && (
              <pre style={{ background: '#1e293b', padding: 16, borderRadius: 8, overflow: 'auto', fontSize: 13, marginTop: 16 }}>
                {this.state.error.stack}
              </pre>
            )}
          </div>
        );
      }

      const nativeSubtitle = showDetails
        ? this.state.error?.message || 'An unexpected error occurred.'
        : 'An unexpected error occurred. Please try again.';

      return (
        <View style={styles.container}>
          <View style={styles.content}>
            <Text style={styles.title}>Something went wrong</Text>
            <Text style={styles.subtitle}>{nativeSubtitle}</Text>
            <Text style={styles.description}>
              Please restart the app or try again.
            </Text>
          </View>
        </View>
      );
    }

    return this.props.children;
  }
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#12131C',
  },
  content: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  title: {
    fontSize: 36,
    color: '#E6E2DC',
    textAlign: 'center',
    fontWeight: 'bold',
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 16,
    color: '#9D9791',
    marginBottom: 12,
    textAlign: 'center',
  },
  description: {
    fontSize: 14,
    color: '#9D9791',
    textAlign: 'center',
    marginTop: 8,
  },
});

export default ErrorBoundary;
