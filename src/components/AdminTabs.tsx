const TABS = [
  { href: "/admin", label: "ระบบ" },
  { href: "/admin/support", label: "ข้อความ support" },
];

export default function AdminTabs({ active }: { active: string }) {
  return (
    <nav className="mb-5 flex shrink-0 items-center gap-2" aria-label="หลังบ้าน">
      {TABS.map((t) => (
        <a
          key={t.href}
          href={t.href}
          aria-current={t.href === active ? "page" : undefined}
          className={`rounded-full px-4 py-2 text-sm font-medium transition ${
            t.href === active ? "bg-brand text-white" : "text-ink/60 hover:bg-black/5"
          }`}
        >
          {t.label}
        </a>
      ))}
      <a href="/" className="ml-auto rounded-full px-3 py-2 text-sm text-ink/60 transition hover:bg-black/5">
        กลับแอป
      </a>
    </nav>
  );
}
