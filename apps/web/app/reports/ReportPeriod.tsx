"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ReportingPeriod } from "@7book/domain/processing-report";

export function ReportPeriod({ period, from, through, returnPath }: { period: ReportingPeriod; from?: string; through?: string;returnPath?:string }) {
  const router = useRouter();
  const [selected, setSelected] = useState(period);
  return <form action="/reports" className="photo-actions report-period">
    {returnPath&&<input type="hidden" name="return" value={returnPath}/>}
    <label><span className="sr-only">Reporting period</span><select name="period" value={selected} onChange={(event) => {
      const next = event.currentTarget.value as ReportingPeriod;
      setSelected(next);
      if (next !== "custom") router.replace("/reports?"+new URLSearchParams({period:next,...(returnPath?{return:returnPath}:{})}), { scroll: false });
    }}>
      <option value="today">Today</option><option value="week">This week</option><option value="month">This month</option>
      <option value="year">This year</option><option value="all">All time</option><option value="custom">Custom</option>
    </select></label>
    {selected === "custom" && <>
      <label>From <input name="from" type="date" defaultValue={from} required /></label>
      <label>Through <input name="through" type="date" defaultValue={through} required /></label>
      <button className="quiet" type="submit">Apply dates</button>
    </>}
  </form>;
}
