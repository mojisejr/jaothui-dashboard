import Link from "next/link";
import { useState } from "react";
import { Plus } from "@phosphor-icons/react";
import {
  intakeTitle,
  primary,
  secondary,
} from "~/components/work-center/Common";
import { JobPage } from "~/components/work-center/JobPage";
import { JobSummary, Order } from "~/components/work-center/Order";
import { useWork } from "~/components/work-center/WorkProvider";
import type { Job } from "~/work-center/types";

export default function Jobs() {
  const work = useWork();
  const [selected, select] = useState<Job>();
  return (
    <JobPage title="รายการงาน">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          className={secondary}
          onClick={() => void work?.reload()}
        >
          โหลดรายการอีกครั้ง
        </button>
        {work?.feed && work.feed.intakeEnabled !== false && (
          <Link className={primary} href="/dashboard/jobs/new">
            <Plus />
            {intakeTitle(work.feed)}
          </Link>
        )}
      </div>
      {work?.stale ? (
        <p role="alert">โหลดรายการไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่</p>
      ) : !work?.feed ? (
        <p role="status">กำลังโหลดรายการ…</p>
      ) : !work.feed.jobs.length ? (
        <p className="glass-card rounded-2xl p-6 text-center text-zinc-300">
          ยังไม่มีงานที่แจ้ง
        </p>
      ) : (
        <ul className="space-y-3">
          {work.feed.jobs.map((job) => (
            <li key={job.id} className="glass-card rounded-2xl p-5">
              <JobSummary job={job} />
              {work.feed?.owner && (
                <button
                  type="button"
                  onClick={() => select(job)}
                  className="min-h-11 text-orange-300"
                >
                  เปิดรายละเอียด →
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {work?.feed?.owner && selected && (
        <Order item={selected} close={() => select(undefined)} />
      )}
    </JobPage>
  );
}
