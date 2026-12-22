import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./ServicePage.module.css";

export function ServicePage({ title, returnPath = "/", children }: { title: string; returnPath?: string; children: ReactNode }) {
  return <article className={styles.page}>
    <div className={styles.heading}>
      <Link className={styles.back} href={returnPath}><ArrowLeft size={19} aria-hidden="true" />Back</Link>
      <h1>{title}</h1>
    </div>
    {children}
  </article>;
}

export function ServiceSection({ title, children }: { title?: string; children: ReactNode }) {
  return <section className={styles.section}>
    {title && <h2>{title}</h2>}
    {children}
  </section>;
}
