"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { rememberGalleryForward } from "./gallery-forward-navigation";

export function ScopedGalleryLink({owner,href,children,className,label}:{owner:string;href:string;children:ReactNode;className?:string;label?:string}) {
  return <Link href={href} className={className} aria-label={label} onNavigate={()=>rememberGalleryForward(owner,href)}>{children}</Link>;
}
