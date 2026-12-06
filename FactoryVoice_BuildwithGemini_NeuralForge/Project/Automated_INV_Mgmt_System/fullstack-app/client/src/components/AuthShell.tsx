import type { ReactNode } from 'react';
import { Boxes, ShieldCheck } from 'lucide-react';

export default function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 lg:grid lg:grid-cols-[1.05fr_0.95fr]">
      <section className="hidden border-r border-white/10 bg-[radial-gradient(circle_at_top_left,_rgba(14,165,233,0.28),_transparent_46%),linear-gradient(145deg,#0f172a,#172554)] p-12 lg:flex lg:flex-col lg:justify-between">
        <div>
          <div className="flex items-center gap-3 text-cyan-300">
            <Boxes size={30} />
            <span className="text-sm font-semibold uppercase tracking-[0.28em]">AIMS Control</span>
          </div>
          <div className="mt-28 max-w-lg">
            <p className="text-sm font-semibold uppercase tracking-[0.24em] text-cyan-300">Warehouse intelligence</p>
            <h1 className="mt-5 text-5xl font-semibold leading-tight text-white">Move inventory with confidence.</h1>
            <p className="mt-6 max-w-md text-lg leading-8 text-slate-300">A secure operating layer for stock accuracy, fulfillment governance, and accountable warehouse work.</p>
          </div>
        </div>
        <div className="flex items-center gap-3 text-sm text-slate-400"><ShieldCheck size={18} className="text-emerald-400" /> Role-aware access and auditable movement history</div>
      </section>
      <section className="flex min-h-screen items-center justify-center px-6 py-12">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden"><div className="flex items-center gap-3 text-cyan-300"><Boxes size={26} /><span className="text-sm font-semibold uppercase tracking-[0.24em]">AIMS Control</span></div></div>
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-cyan-400">Secure workspace</p>
          <h2 className="mt-3 text-3xl font-semibold text-white">{title}</h2>
          <p className="mt-2 text-sm leading-6 text-slate-400">{subtitle}</p>
          <div className="mt-8">{children}</div>
        </div>
      </section>
    </main>
  );
}
