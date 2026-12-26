import { useCallback, useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { viewportStore } from './stores/viewportStore';
import { userBookmarkStore } from './stores/userBookmarkStore';
import { ApeironViewport } from './components/ApeironViewport';
import { ApeironHUD } from './components/ApeironHUD';
import { SceneDropOverlay } from './components/SceneDropOverlay';
import { TelemetryDashboard } from './components/TelemetryDashboard';
import { WebGPUFallback } from './components/WebGPUFallback';
import './App.css';

function App() {
  const isTelemetryOpen = useStore(viewportStore, (s) => s.isTelemetryOpen);
  const telemetryDock = useStore(viewportStore, (s) => s.telemetryDock);
  const isHudHidden = useStore(viewportStore, (s) => s.isHudHidden);
  const engineError = useStore(viewportStore, (s) => s.engineError);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    void userBookmarkStore.getState().hydrate();
  }, []);

  const handleRetry = useCallback(() => {
    viewportStore.getState().setEngineError(null);
    setRetryCount((count) => count + 1);
  }, []);

  return (
    <div className={`app-container dock-${telemetryDock}`}>
      <div className="scene-container">
        <ApeironHUD disabled={Boolean(engineError)}>
          <div className="viewport-stage">
            <ApeironViewport key={retryCount} />
            {!engineError && <SceneDropOverlay />}
            {engineError && <WebGPUFallback error={engineError} onRetry={handleRetry} />}
          </div>
        </ApeironHUD>
      </div>
      {!engineError && isTelemetryOpen && !isHudHidden && <TelemetryDashboard />}
    </div>
  );
}

export default App;
