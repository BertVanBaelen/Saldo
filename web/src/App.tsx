import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { AppProvider, useApp } from './app/AppContext';
import { featureOfScreen, screenOf } from './app/nav';
import { Shell } from './components/Shell';
import { Icon, Logo } from './components/Icon';
import { Bare, Skel } from './components/ui';
import { api, ApiError, errorMessage, isAbort, onUnauthorized } from './lib/api';
import type { Me } from './lib/types';
import { Start } from './pages/Start';
import { Transacties } from './pages/Transacties';
import { Rekeningen } from './pages/Rekeningen';
import { Rekening } from './pages/Rekening';
import { Meer } from './pages/Meer';
import { Instellingen } from './pages/Instellingen';
import { BankKoppelen, Bankkoppelingen, BankTerug } from './pages/Bankkoppelingen';
import { SaxoTerug } from './pages/Saxo';
import { NotBuilt } from './pages/NotBuilt';
import { FeatureOff } from './pages/FeatureOff';
import { FirstRun } from './pages/FirstRun';
import { Overzicht } from './pages/Overzicht';
import { Importeren } from './pages/Importeren';
import { Vorderingen } from './pages/Vorderingen';
import { Kassabon } from './pages/Kassabon';
import { Categorieen } from './pages/Categorieen';
import { Vermogen } from './pages/Vermogen';
import { LinkPage, SignIn } from './pages/Inloggen';

// Planning brings the UI library (React Aria, ~70 kB gzipped): its own chunk, loaded when the screen opens. The service worker
// precaches every bundle file, so the chunk is there offline too.
const loadPlanning = () => import('./pages/Planning');
const loadPlanningInstellen = () => import('./pages/PlanningInstellen');
const loadMeldingen = () => import('./pages/Meldingen');
const loadOnderdelen = () => import('./pages/Onderdelen');
const loadOverzichtBon = () => import('./pages/OverzichtBon');
const Planning = lazy(() => loadPlanning().then((m) => ({ default: m.Planning })));
const PlanningInstellen = lazy(() => loadPlanningInstellen().then((m) => ({ default: m.PlanningInstellen })));
// Meldingen uses the same UI library (the Switch), so it is its own chunk too.
const Meldingen = lazy(() => loadMeldingen().then((m) => ({ default: m.Meldingen })));
// Onderdelen brings React Aria's GridList with drag and drop (1.3-1): its own chunk as well.
const Onderdelen = lazy(() => loadOnderdelen().then((m) => ({ default: m.Onderdelen })));
// The overview receipt brings the printer and the same UI library: its own chunk as well (phase 0.9-3d).
const OverzichtBon = lazy(() => loadOverzichtBon().then((m) => ({ default: m.OverzichtBon })));

/** The pages of an optional feature: its "staat uit" screen while the user has it off (1.3-1, decision 7); the address stays as asked. */
function FeatureGuard() {
  const { pathname } = useLocation();
  const { featureOn } = useApp();
  const feature = featureOfScreen(screenOf(pathname));
  return feature && !featureOn(feature) ? <FeatureOff id={feature} /> : <Outlet />;
}

/** The pages of a signed-in viewer, inside the shell. */
export function AppRoutes() {
  const { featureOn, tabs } = useApp();
  const planningOn = featureOn('planning');
  const overzichtOn = featureOn('overzicht');
  // Once the first screen is up and the app is idle, the lazy chunks of the features that are on load, so they open at once; a failure only means a later load.
  useEffect(() => {
    const chunks = [loadMeldingen, loadOnderdelen, ...(planningOn ? [loadPlanning, loadPlanningInstellen] : []), ...(overzichtOn ? [loadOverzichtBon] : [])];
    const load = () => chunks.forEach((l) => void l().catch(() => undefined));
    if (window.requestIdleCallback) {
      const id = window.requestIdleCallback(load, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(load, 2000);
    return () => window.clearTimeout(id);
  }, [planningOn, overzichtOn]);

  // Never chosen (1.3-4): the picker instead of the routes; the address stays, so a deep link opens after "Doorgaan".
  if (tabs === null) return <FirstRun />;

  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Start />} />
        <Route path="transacties" element={<Transacties />} />
        <Route path="rekeningen" element={<Rekeningen />} />
        <Route path="rekeningen/:id" element={<Rekening />} />
        <Route path="meer" element={<Meer />} />
        <Route element={<FeatureGuard />}>
          <Route path="vermogen" element={<Vermogen />} />
          <Route path="overzicht" element={<Overzicht />} />
          <Route
            path="overzicht/bon/:periode/:van"
            element={
              <Suspense
                fallback={
                  <div className="page" role="status" aria-label="Overzichtsbon laden">
                    <Skel w={200} h={32} />
                    <Skel w="100%" h={280} />
                  </div>
                }
              >
                <OverzichtBon />
              </Suspense>
            }
          />
          <Route
            path="planning"
            element={
              <Suspense
                fallback={
                  <div className="page" role="status" aria-label="Planning laden">
                    <Skel w={160} h={32} />
                    <Skel w="100%" h={280} />
                  </div>
                }
              >
                <Planning />
              </Suspense>
            }
          />
          <Route
            path="planning/instellen"
            element={
              <Suspense
                fallback={
                  <div className="page" role="status" aria-label="Planning instellen laden">
                    <Skel w={220} h={32} />
                    <Skel w="100%" h={280} />
                  </div>
                }
              >
                <PlanningInstellen />
              </Suspense>
            }
          />
          <Route path="vorderingen" element={<Vorderingen />} />
        </Route>
        <Route path="bankkoppelingen" element={<Bankkoppelingen />} />
        <Route path="bankkoppelingen/koppelen" element={<BankKoppelen />} />
        <Route path="bankkoppelingen/terug" element={<BankTerug />} />
        <Route path="categorieen" element={<Categorieen />} />
        <Route path="importeren" element={<Importeren />} />
        <Route path="kassabon" element={<Kassabon />} />
        <Route
          path="meldingen"
          element={
            <Suspense
              fallback={
                <div className="page" role="status" aria-label="Meldingen laden">
                  <Skel w={160} h={32} />
                  <Skel w="100%" h={120} />
                </div>
              }
            >
              <Meldingen />
            </Suspense>
          }
        />
        <Route
          path="onderdelen"
          element={
            <Suspense
              fallback={
                <div className="page" role="status" aria-label="Onderdelen laden">
                  <Skel w={160} h={32} />
                  <Skel w="100%" h={320} />
                </div>
              }
            >
              <Onderdelen />
            </Suspense>
          }
        />
        <Route path="instellingen/saxo/terug" element={<SaxoTerug />} />
        <Route path="instellingen/:section?" element={<Instellingen />} />
        <Route path="*" element={<NotBuilt id={null} />} />
      </Route>
    </Routes>
  );
}

/** Sign-in and the links from e-mails and the add-on log are public; everything else waits for the viewer. */
export function Root() {
  return (
    <Routes>
      <Route path="/inloggen" element={<SignIn />} />
      <Route path="/setup/:token" element={<LinkPage kind="setup" />} />
      <Route path="/uitnodiging/:token" element={<LinkPage kind="invitation" />} />
      <Route path="/nieuw-wachtwoord/:token" element={<LinkPage kind="password_reset" />} />
      <Route path="*" element={<Gate />} />
    </Routes>
  );
}

type Boot = { me: Me } | { error: string; status: number } | 'signed-out' | null;

/**
 * Loads the viewer (GET /api/me) before the app opens. Without a signed-in device, or when any later request
 * answers 401, it goes to sign-in and remembers the page, to come back to it afterwards. In demo mode
 * /api/me answers at once, so nobody sees sign-in.
 */
function Gate() {
  const { pathname, search } = useLocation();
  const [boot, setBoot] = useState<Boot>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setBoot(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => onUnauthorized(() => setBoot('signed-out')), []);

  useEffect(() => {
    const ctl = new AbortController();
    api.me(ctl.signal).then(
      (me) => setBoot({ me }),
      (e) => {
        if (isAbort(e)) return;
        const status = e instanceof ApiError ? e.status : 0;
        setBoot(status === 401 ? 'signed-out' : { error: errorMessage(e), status });
      },
    );
    return () => ctl.abort();
  }, [attempt]);

  if (boot === 'signed-out') {
    const here = pathname + search;
    return <Navigate to={here === '/' ? '/inloggen' : '/inloggen?terug=' + encodeURIComponent(here)} replace />;
  }

  if (boot && 'me' in boot) {
    return (
      <AppProvider me={boot.me}>
        <AppRoutes />
      </AppProvider>
    );
  }

  if (boot) {
    const offline = boot.status === 0 && typeof navigator !== 'undefined' && navigator.onLine === false;
    return (
      <Bare>
        <section className="boot anim-in" role="alert">
          <span className="boot-logo">
            <Logo size={48} radius={13} />
          </span>
          <h1>{offline ? 'Je bent offline' : 'Saldo is niet bereikbaar'}</h1>
          <p>{offline ? 'Saldo bewaart geen financiële gegevens op dit toestel. Maak verbinding om je rekeningen te zien.' : boot.error}</p>
          <button type="button" className="btn btn--primary" onClick={retry}>
            <Icon name="sync" size={18} stroke={2.2} />
            Opnieuw proberen
          </button>
        </section>
      </Bare>
    );
  }

  return (
    <Bare>
      <div className="boot" role="status" aria-label="Saldo laden">
        <span className="boot-logo boot-logo--pulse">
          <Logo size={48} radius={13} />
        </span>
      </div>
    </Bare>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Root />
    </BrowserRouter>
  );
}
