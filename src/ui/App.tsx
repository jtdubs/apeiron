import { useCallback, useState } from 'react';
import { useStore } from 'zustand';
import { viewportStore } from './stores/viewportStore';
import { ApeironViewport } from './components/ApeironViewport';
import { ApeironHUD } from './components/ApeironHUD';
import { TelemetryDashboard } from './components/TelemetryDashboard';
import { WebGPUFallback } from './components/WebGPUFallback';
import './App.css';

function App() {
  const isTelemetryOpen = useStore(viewportStore, (s) => s.isTelemetryOpen);
  const telemetryDock = useStore(viewportStore, (s) => s.telemetryDock);
  const engineError = useStore(viewportStore, (s) => s.engineError);
  const [retryCount, setRetryCount] = useState(0);

  const handleRetry = useCallback(() => {
    viewportStore.getState().setEngineError(null);
    setRetryCount((count) => count + 1);
  }, []);

  return (
    <div className={`app-container dock-${telemetryDock}`}>
      <div className="scene-container">
        <ApeironViewport key={retryCount} />
        {engineError ? (
          <WebGPUFallback error={engineError} onRetry={handleRetry} />
        ) : (
          <ApeironHUD />
        )}
      </div>
      {!engineError && isTelemetryOpen && <TelemetryDashboard />}
    </div>
  );
}

export default App;
