import { ArrowLeft } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import Link from "next/link";
import AmbientOrbs from "~/components/ui/AmbientOrbs";
import Header from "~/components/ui/Header";
import { useWork } from "./WorkProvider";
export function JobPage({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const work = useWork();
  return (
    <div className="relative min-h-screen bg-dark">
      <AmbientOrbs />
      <Header />
      <main className="relative mx-auto w-full max-w-2xl px-4 pb-12 pt-9">
        <Link
          href="/dashboard"
          className="inline-flex min-h-11 items-center gap-2 text-sm text-zinc-300"
        >
          <ArrowLeft /> หน้าหลัก
        </Link>
        <h2 className="mb-5 mt-3 text-3xl font-medium">{title}</h2>
        {work ? children : <p role="status">ยังไม่พร้อมใช้งาน</p>}
      </main>
    </div>
  );
}
