import { useEffect, useMemo, useState } from 'react';
import { Menu, Plus, Search } from 'lucide-react';
import { downloadEngine, type EngineSnapshot } from './engine/downloadEngine.ts';
import type { FilterView, ToastItem } from './types.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { QueueTable } from './components/QueueTable.tsx';
import { SegmentInspector } from './components/SegmentInspector.tsx';
import { AddDownloadModal } from './components/AddDownloadModal.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import { ToastStack } from './components/ToastStack.tsx';

export default function App() {
  const [snapshot, setSnapshot] = useState<EngineSnapshot>(() => downloadEngine.getSnapshot());
  const [activeFilter, setActiveFilter] = useState<FilterView>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [addModalTab, setAddModalTab] = useState<'single' | 'batch'>('single');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const unsub = downloadEngine.subscribe(setSnapshot);
    const unsubToasts = downloadEngine.subscribeToasts((toast) => {
      setToasts((prev) => [...prev.slice(-3), toast]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== toast.id));
      }, 4500);
    });
    void downloadEngine.init();
    return () => {
      unsub();
      unsubToasts();
    };
  }, []);

  // Keep selectedTaskId valid if a task is removed
  useEffect(() => {
    if (selectedTaskId && !snapshot.tasks.some((t) => t.id === selectedTaskId)) {
      setSelectedTaskId(null);
    }
  }, [snapshot.tasks, selectedTaskId]);

  const counts = useMemo<Record<FilterView, number>>(() => {
    const base: Record<FilterView, number> = {
      all: snapshot.tasks.length,
      downloading: 0,
      queued: 0,
      paused: 0,
      completed: 0,
      error: 0,
    };
    for (const t of snapshot.tasks) {
      if (t.status === 'downloading' || t.status === 'assembling' || t.status === 'probing') {
        base.downloading++;
      } else if (t.status === 'queued') {
        base.queued++;
      } else if (t.status === 'paused') {
        base.paused++;
      } else if (t.status === 'completed') {
        base.completed++;
      } else if (t.status === 'error') {
        base.error++;
      }
    }
    return base;
  }, [snapshot.tasks]);

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return snapshot.tasks.filter((task) => {
      if (activeFilter !== 'all') {
        if (activeFilter === 'downloading') {
          if (task.status !== 'downloading' && task.status !== 'assembling' && task.status !== 'probing') {
            return false;
          }
        } else if (task.status !== activeFilter) {
          return false;
        }
      }
      if (q) {
        return (
          task.filename.toLowerCase().includes(q) ||
          task.url.toLowerCase().includes(q) ||
          task.finalUrl.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [snapshot.tasks, activeFilter, searchQuery]);

  const selectedTask = selectedTaskId
    ? snapshot.tasks.find((t) => t.id === selectedTaskId) || null
    : null;

  const hasCachedCompleted = snapshot.tasks.some((t) => t.status === 'completed' && t.hasCachedData);

  const openAdd = (tab: 'single' | 'batch') => {
    setAddModalTab(tab);
    setAddModalOpen(true);
  };

  const pushToast = (title: string, tone: ToastItem['tone'], detail?: string) => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev.slice(-3), { id, title, tone, detail }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3200);
  };

  const handleCopyText = (label: string, text: string) => {
    if (!navigator.clipboard) return;
    navigator.clipboard
      .writeText(text)
      .then(() => pushToast(`${label} copied`, 'info'))
      .catch(() => pushToast(`Unable to copy ${label}`, 'error'));
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E14] text-[#E6EDF3]">
      {/* Top Bar — 3 clean single-line zones */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-8 border-b border-white/[0.08] bg-[#0F141C] px-4 lg:px-5">
        {/* Zone 1: Single-line Brand Wordmark */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open navigation menu"
            className="rounded-md p-1.5 text-slate-400 hover:bg-white/[0.06] hover:text-slate-100 lg:hidden"
          >
            <Menu className="h-4 w-4" />
          </button>
          <span className="font-display text-[17px] font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
            Conduit
          </span>
        </div>

        {/* Zone 2: Concise nav links */}
        <nav className="hidden items-center gap-6 text-[13px] font-medium text-slate-400 md:flex">
          <button
            type="button"
            onClick={() => setActiveFilter('all')}
            className="transition-colors hover:text-slate-100 whitespace-nowrap shrink-0"
          >
            Queue
          </button>
          <button
            type="button"
            onClick={() => setActiveFilter('downloading')}
            className="transition-colors hover:text-slate-100 whitespace-nowrap shrink-0"
          >
            Active
          </button>
          <button
            type="button"
            onClick={() => openAdd('batch')}
            className="transition-colors hover:text-slate-100 whitespace-nowrap shrink-0"
          >
            Batch Import
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="transition-colors hover:text-slate-100 whitespace-nowrap shrink-0"
          >
            Settings
          </button>
        </nav>

        {/* Zone 3: Single Primary Action */}
        <button
          type="button"
          onClick={() => openAdd('single')}
          className="flex items-center gap-1.5 rounded-md bg-[#38BDF8] px-3.5 py-2 text-xs font-semibold text-[#0B0E14] transition-colors hover:bg-[#7DD3FC] whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          Add Download
        </button>
      </header>

      {/* Main Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          activeFilter={activeFilter}
          onSelectFilter={setActiveFilter}
          counts={counts}
          settings={snapshot.settings}
          onUpdateSettings={(patch) => downloadEngine.updateSettings(patch)}
          storage={snapshot.storage}
          aggregateSpeedBps={snapshot.aggregateSpeedBps}
          hasCachedCompleted={hasCachedCompleted}
          onPauseAll={() => downloadEngine.pauseAll()}
          onResumeAll={() => downloadEngine.resumeAll()}
          onClearCompletedCache={() => void downloadEngine.clearCompletedCache()}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#0B0E14]">
          {/* Workspace Toolbar (Search & View Context) */}
          <div className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-white/[0.07] px-5">
            <div className="flex items-center gap-2 text-[13px]">
              <span className="font-medium text-slate-200 whitespace-nowrap">
                {activeFilter === 'all'
                  ? 'All Downloads'
                  : activeFilter.charAt(0).toUpperCase() + activeFilter.slice(1)}
              </span>
              <span aria-hidden="true" className="text-slate-600">
                ·
              </span>
              <span className="font-mono text-[12px] tabular-nums text-slate-400">
                {filteredTasks.length} {filteredTasks.length === 1 ? 'item' : 'items'}
              </span>
            </div>

            <div className="relative w-full max-w-[260px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by filename or URL..."
                aria-label="Filter downloads"
                className="w-full rounded-md border border-white/[0.08] bg-[#11161F] py-1.5 pl-8 pr-3 text-xs text-slate-200 placeholder:text-slate-500 focus:border-[#38BDF8]/50 focus:outline-none"
              />
            </div>
          </div>

          {/* Queue Table */}
          <QueueTable
            tasks={filteredTasks}
            segmentsByTask={snapshot.segmentsByTask}
            selectedTaskId={selectedTaskId}
            onSelectTask={(id) => setSelectedTaskId((prev) => (prev === id ? null : id))}
            onStart={(id) => downloadEngine.startTask(id)}
            onPause={(id) => downloadEngine.pauseTask(id)}
            onRetry={(id) => downloadEngine.startTask(id)}
            onRemove={(id) => void downloadEngine.removeTask(id, true)}
            onSaveAgain={(id) => void downloadEngine.saveCompletedAgain(id)}
            onMovePriority={(id, dir) => downloadEngine.movePriority(id, dir)}
            onOpenAdd={() => openAdd('single')}
            onOpenBatch={() => openAdd('batch')}
            hasActiveFilter={activeFilter !== 'all' || searchQuery.trim().length > 0}
            onResetFilter={() => {
              setActiveFilter('all');
              setSearchQuery('');
            }}
          />

          {/* Docked Segment Inspector */}
          {selectedTask && (
            <SegmentInspector
              task={selectedTask}
              segments={snapshot.segmentsByTask[selectedTask.id] || []}
              speedLimitBps={snapshot.settings.speedLimitBps}
              onClose={() => setSelectedTaskId(null)}
              onUpdateThreads={(id, n) => void downloadEngine.updateTaskThreads(id, n)}
              onVerifyChecksum={(id, exp) => void downloadEngine.computeChecksum(id, exp)}
              onSaveExpectedHash={(id, exp) => void downloadEngine.setExpectedHash(id, exp)}
              onRestart={(id) => void downloadEngine.restartTask(id)}
              onSaveAgain={(id) => void downloadEngine.saveCompletedAgain(id)}
              onCopyText={handleCopyText}
            />
          )}
        </main>
      </div>

      {/* Modals */}
      <AddDownloadModal
        open={addModalOpen}
        initialTab={addModalTab}
        defaultThreads={snapshot.settings.defaultThreads}
        onClose={() => setAddModalOpen(false)}
        onEnqueue={async (options) => {
          const task = await downloadEngine.enqueue(options);
          setSelectedTaskId(task.id);
        }}
      />

      <SettingsModal
        open={settingsOpen}
        settings={snapshot.settings}
        onUpdate={(patch) => downloadEngine.updateSettings(patch)}
        onClose={() => setSettingsOpen(false)}
      />

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
