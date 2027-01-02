import { useEffect, useRef, useState } from 'react';
import {
  ACTIVITY_WINDOWS, SERVICES, calibrationNote, exchangePageStatus, exchangeTab, exchangeTabSearch, isDetailListKey, isHealthListKey, kpiCount, listKeyDays, listKeyForDays, needsAttention, serviceStatus, STORAGE_PANEL,
  type ActivityDays, type Kpi, type ServiceKey, type ServiceSnapshot,
} from '@hub/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { dashboardClient, getConsentInfo } from '../data/client';
import { safeConsentUrl } from '../msal';
import { ChartSection } from '../components/Charts';
import { DeliveryLookup } from '../components/DeliveryLookup';
import { listButton, useDrawerRoute } from '../components/DetailDrawer';
import { DetailPanel } from '../components/DetailPanel';
import { ConfigurationTab, ExchangeTabList, ExchangeTabPanel, SecurityTab } from '../components/ExchangeTabs';
import { FindingPanel, findingLists, insightAction } from '../components/FindingPanel';
import { HealthBoard } from '../components/HealthBoard';
import { StoragePanel } from '../components/OperatorRecords';
import {
  Header, KpiCard, DataTable, StatePanel, StatusChip, kpiAnchorId, type KpiPie, type OpenList,
} from '../components';

const PANEL_PARAMS = ['panel', 'item'];

function metricWindowValue(metric: Kpi | undefined, days: ActivityDays): number | null {
  if (!metric) return null;
  const fromWindow = metric.activityCounts?.[days];
  if (typeof fromWindow === 'number' && Number.isFinite(fromWindow) && fromWindow >= 0) {
    return fromWindow;
  }
  return kpiCount(metric.value);
}

const ACTIVITY_PIE_SPEC = new Map<string, { activeLabel: string; inactiveLabel: string }>([
  ['Total teams', { activeLabel: 'Active teams', inactiveLabel: 'Inactive teams' }],
  ['Total sites', { activeLabel: 'Active sites', inactiveLabel: 'Inactive sites' }],
]);

function buildActivityBreakdownPie(
  metrics: Kpi[],
  days: ActivityDays,
  totalLabel: string,
  openFor: (metric: Kpi) => OpenList | undefined,
): KpiPie | undefined {
  const spec = ACTIVITY_PIE_SPEC.get(totalLabel);
  if (!spec) return undefined;
  const activeMetric = metrics.find((m) => m.label === spec.activeLabel);
  const inactiveMetric = metrics.find((m) => m.label === spec.inactiveLabel);
  const active = metricWindowValue(activeMetric, days);
  const inactive = metricWindowValue(inactiveMetric, days);
  if (active === null || inactive === null || active + inactive <= 0) {
    return undefined;
  }
  return {
    segments: [
      { label: 'Active', ariaLabel: spec.activeLabel, value: active, tone: 'primary', open: activeMetric && openFor(activeMetric) },
      { label: 'Inactive', ariaLabel: spec.inactiveLabel, value: inactive, tone: 'warning', open: inactiveMetric && openFor(inactiveMetric) },
    ],
  };
}

/** Active/Inactive cards fold into the Total card's pie, so their anchors fall back to that card. */
function findKpiCard(anchorId: string): HTMLElement | null {
  const card = document.getElementById(anchorId);
  if (card) return card;
  for (const [totalLabel, spec] of ACTIVITY_PIE_SPEC) {
    if (anchorId === kpiAnchorId(spec.activeLabel) || anchorId === kpiAnchorId(spec.inactiveLabel)) {
      return document.getElementById(kpiAnchorId(totalLabel));
    }
  }
  return null;
}

function ServiceMetrics({ snapshot, openKey, onOpenList }: {
  snapshot: ServiceSnapshot; openKey: string | null; onOpenList: (key: string) => void;
}) {
  const metrics = snapshot.kpis;
  // A link to a list for another window also selects that window behind the panel.
  const [days, setDays] = useState<ActivityDays>(() => listKeyDays(openKey) ?? 90);
  const hasActivity = metrics.some((k) => k.activityCounts);
  const findings = findingLists(snapshot);

  const withAction = (k: Kpi): Kpi => {
    const action = insightAction(snapshot, (kpi) => kpi.label === k.label);
    return action && !k.hint.includes(action) ? { ...k, hint: `${k.hint}\nAction: ${action}` } : k;
  };

  const openFor = (k: Kpi): OpenList | undefined => {
    // These open without a count too: one to enter the capacity, the other to see assigned changes.
    if (k.listKey === STORAGE_PANEL || k.listKey === 'health-unassigned-changes') {
      const panel = k.listKey;
      return { key: panel, run: () => onOpenList(panel) };
    }
    if (!((metricWindowValue(k, days) ?? 0) > 0)) return undefined;
    const key = k.listKey ? (k.activityCounts ? listKeyForDays(k.listKey, days) : k.listKey) : findings.get(k.label)?.key;
    if (!key || !(isDetailListKey(key) || isHealthListKey(key) || findings.has(k.label))) return undefined;
    return { key, run: () => onOpenList(key) };
  };

  const piesByLabel = new Map<string, KpiPie>();
  const hiddenLabels = new Set<string>();
  for (const [totalLabel, spec] of ACTIVITY_PIE_SPEC) {
    if (!metrics.some((k) => k.label === totalLabel)) continue;
    const pie = buildActivityBreakdownPie(metrics, days, totalLabel, openFor);
    if (pie) {
      piesByLabel.set(totalLabel, pie);
      hiddenLabels.add(spec.activeLabel);
      hiddenLabels.add(spec.inactiveLabel);
    }
  }
  const visibleMetrics = hiddenLabels.size
    ? metrics.filter((k) => !hiddenLabels.has(k.label))
    : metrics;

  return (
    <section className="section-block" aria-label="Service indicators">
      {hasActivity && (
        <div className="kpi-toolbar">
          <div className="filter-chips" role="group" aria-label="Activity window">
            {ACTIVITY_WINDOWS.map((windowDays) => (
              <button
                key={windowDays}
                type="button"
                className={`filter-chip${days === windowDays ? ' active' : ''}`}
                aria-pressed={days === windowDays}
                onClick={() => setDays(windowDays)}
              >
                {windowDays} days
              </button>
            ))}
          </div>
        </div>
      )}

      {visibleMetrics.length ? (
        <div className="kpi-grid" aria-live="polite">
          {visibleMetrics.map((k) => (
            <KpiCard
              key={k.label}
              k={
                k.activityCounts
                  ? { ...k, value: String(k.activityCounts[days]), statusText: `${days} days` }
                  : withAction(k)
              }
              pie={piesByLabel.get(k.label)}
              open={openFor(k)}
            />
          ))}
        </div>
      ) : (
        <StatePanel
          state="empty"
          title="No indicators available"
          description="This collection did not return any KPI values."
        />
      )}
    </section>
  );
}


export default function ServicePage() {
  const { key = '' } = useParams();
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const svc = SERVICES.find((service) => service.key === key);
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ['service', key],
    queryFn: () => dashboardClient.getService(svc!.key),
    enabled: !!svc,
    // Always read again: open lists do so too, and a card must not lag behind its list.
    refetchInterval: (query) => (query.state.data?.pending ? 4000 : 60_000),
  });

  const isExchange = key === 'exchange';
  const tab = isExchange ? exchangeTab(search, hash) : 'overview';
  // A separate request, so that Overview and these tabs cannot hide each other's data.
  const configuration = useQuery({
    queryKey: ['exchange-configuration'],
    queryFn: () => dashboardClient.getExchangeConfiguration(),
    enabled: isExchange,
    refetchInterval: (query) => (query.state.data?.pending ? 4000 : 60_000),
  });
  const configurationQuery = { data: configuration.data, error: configuration.error, retry: () => void configuration.refetch() };

  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => getConsentInfo(),
    enabled: !!svc && !!q.data?.error && !dashboardClient.isDemo,
  });

  const refresh = useMutation({
    mutationFn: (serviceKey: ServiceKey) => dashboardClient.refreshService(serviceKey),
    onSuccess: (_data, serviceKey) => {
      qc.invalidateQueries({ queryKey: ['service', serviceKey] });
      if (serviceKey === 'exchange') qc.invalidateQueries({ queryKey: ['exchange-configuration'] });
    },
  });
  const { reset: resetRefresh } = refresh;

  useEffect(() => {
    resetRefresh();
  }, [key, resetRefresh]);

  const drawer = useDrawerRoute(PANEL_PARAMS);
  const requested = drawer.params.get('panel');
  // This finding had a list of up to 50 rows. Saved links open the full list that replaced it.
  const panel = requested === 'finding-I26' ? 'sites-ownerless' : requested;
  const panelOpen = panel !== null;

  // Once per link: refreshed data must not move the page again, and an open panel keeps it still.
  const scrolledFor = useRef('');
  useEffect(() => {
    if (q.isLoading || !q.data) return;
    const target = `${key}${hash}`;
    if (scrolledFor.current === target) return;
    if (hash.startsWith('#kpi-') && !panelOpen) {
      const card = findKpiCard(hash.slice(1));
      if (!card) return;
      card.scrollIntoView({ block: 'start' });
    }
    scrolledFor.current = target;
  }, [key, hash, panelOpen, q.isLoading, q.data]);

  if (!svc) {
    return (
      <StatePanel
        state="empty"
        title="Service not found"
        description="The requested service does not exist in the service registry."
        action={<Link className="text-link" to="/">Back to overview</Link>}
      />
    );
  }

  const snapshot = q.data;
  const waiting = !!snapshot?.pending && !snapshot.kpis.length;
  const pageReady =
    !!snapshot && !snapshot.error && !snapshot.notImplemented && !waiting;
  const chartCount = snapshot?.charts?.length ?? 0;
  const tableCount = snapshot?.tables?.length ?? 0;
  const chartTableSplit = pageReady && chartCount === 1 && tableCount === 1;
  const consentUrl = safeConsentUrl(me.data?.consentUrl);
  const ownStatus = snapshot
    ? snapshot.error || snapshot.notImplemented || waiting
      ? 'in'
      : serviceStatus(snapshot)
    : 'in';
  const status = isExchange ? exchangePageStatus(ownStatus, configuration.data, !!configuration.error) : ownStatus;
  const calibrationOf = (key: string) => calibrationNote(snapshot?.kpis.find((k) => k.listKey === key));
  const ownChecks = snapshot && !snapshot.error && !waiting ? snapshot.posture ?? [] : undefined;

  const overview = (
    <>
      {snapshot && !snapshot.pending && !snapshot.error && !snapshot.notImplemented && (
        <div className="service-summary">
          <StatusChip s={status} />
          <span className="caption">
            {snapshot.kpis.length} indicators reported by this collector
          </span>
        </div>
      )}

      {q.isLoading && <StatePanel state="loading" />}

      {q.error && (
        <StatePanel
          state="failed"
          title="Could not load service data"
          description={(q.error as Error).message}
          action={
            <button
              className="button secondary"
              type="button"
              onClick={() => q.refetch()}
            >
              Try again
            </button>
          }
        />
      )}

      {snapshot?.error && (
        <StatePanel
          state="failed"
          title="Collection failed"
          description={snapshot.error}
          action={
            consentUrl ? (
              <a
                className="button secondary"
                href={consentUrl}
                target="_blank"
                rel="noreferrer"
              >
                Review admin consent <ExternalLink size={15} aria-hidden="true" />
              </a>
            ) : undefined
          }
        />
      )}

      {snapshot?.notImplemented && (
        <StatePanel
          state="unsupported"
          title="Collector not implemented"
          description={`There is no data collector for ${svc.label} yet.`}
        />
      )}

      {waiting && <StatePanel state="loading" />}

      {!q.error && pageReady && (
        <>
          <ServiceMetrics key={svc.key} snapshot={snapshot} openKey={panel} onOpenList={(listKey) => drawer.open('panel', listKey)} />
          {chartTableSplit ? (
            <div className="service-insights-split" aria-label="Visual insights and details">
              <ChartSection charts={snapshot.charts} />
              <DataTable t={snapshot.tables[0]} />
            </div>
          ) : (
            <ChartSection charts={snapshot.charts} />
          )}
        </>
      )}

      {!q.error && svc.key === 'defender' && snapshot?.deliveryLookup && <DeliveryLookup />}

      {snapshot && !snapshot.notImplemented && svc.key === 'health' && (
        <HealthBoard
          healthItems={snapshot.healthItems} tables={snapshot.tables} collectedAt={snapshot.collectedAt}
          calibration={calibrationOf('health-unassigned-changes')} failed={!!snapshot.error || waiting}
        />
      )}

      {pageReady && svc.key !== 'health' && tableCount > 0 && !chartTableSplit && (
        <section className="section-block">
          <div className="section-heading">
            <div>
              <h2>Details</h2>
              <p className="caption">
                Records and findings returned by the collector
              </p>
            </div>
          </div>

          <div className="data-table-grid">
            {snapshot.tables.map((table) => (
              <DataTable key={`${svc.key}-${table.title}`} t={table} />
            ))}
          </div>
        </section>
      )}
    </>
  );

  return (
    <div className="dashboard-page">
      <Link className="back-link" to="/">
        <ArrowLeft size={16} aria-hidden="true" /> Overview
      </Link>

      <Header
        title={svc.label}
        at={(tab === 'overview' ? snapshot?.collectedAt : configuration.data?.collectedAt) || undefined}
        onRefresh={() => refresh.mutate(svc.key)}
        busy={refresh.isPending || !!snapshot?.pending || (tab !== 'overview' && !!configuration.data?.pending)}
      />

      {refresh.error && (
        <StatePanel
          state="failed"
          title="Refresh failed"
          description={(refresh.error as Error).message}
        />
      )}

      {isExchange ? (
        <>
          <ExchangeTabList
            tab={tab}
            attention={needsAttention([...(configuration.data?.findings ?? []), ...(ownChecks ?? [])])}
            onSelect={(next, replace) => navigate({ pathname, search: exchangeTabSearch(search, next) }, { replace })}
          />
          <ExchangeTabPanel tab={tab}>
            {tab === 'overview' && overview}
            {tab === 'configuration' && <ConfigurationTab {...configurationQuery} />}
            {tab === 'security' && (
              <SecurityTab
                query={configurationQuery}
                existing={ownChecks}
                existingFailed={!!q.error || !!snapshot?.error}
              />
            )}
          </ExchangeTabPanel>
        </>
      ) : overview}

      {panel === STORAGE_PANEL && svc.key === 'sharepoint' ? (
        <StoragePanel snapshotAt={snapshot?.collectedAt || undefined} onClose={drawer.close} returnFocus={() => listButton(panel)} />
      ) : panel !== null && svc.key !== 'health' && (panel.startsWith('finding-') ? (
        <FindingPanel snapshot={snapshot} panel={panel} loading={q.isLoading} onClose={drawer.close} returnFocus={() => listButton(panel)} />
      ) : (
        <DetailPanel
          service={svc.key}
          listKey={panel}
          action={snapshot && insightAction(snapshot, (k) => k.listKey === panel)}
          calibration={calibrationOf(panel)}
          itemRef={drawer.params.get('item')}
          snapshotAt={snapshot?.collectedAt || undefined}
          pageLoading={q.isLoading}
          onOpenItem={(ref) => drawer.open('item', ref)}
          onBack={() => drawer.back('item')}
          onClose={drawer.close}
          returnFocus={() => listButton(panel)}
        />
      ))}
    </div>
  );
}
