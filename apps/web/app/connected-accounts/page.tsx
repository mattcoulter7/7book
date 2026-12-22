import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { hosted } from "@7book/domain/credits";
import { ServicePage, ServiceSection } from "../ServicePage";
import { serviceReturn } from "../service-return";

export default async function ConnectedAccounts({ searchParams }: { searchParams: Promise<{ return?: string | string[] }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const returnPath = serviceReturn((await searchParams).return);
  const detailsReturn = `/connected-accounts?${new URLSearchParams({ return: returnPath })}`;
  return <ServicePage title="Connected accounts" returnPath={returnPath}>
    <ServiceSection title="Sign-in"><p>{hosted ? "The sign-in provider you used to create your 7book account manages your password and sign-in."
      : "Your account provider manages sign-in for this 7book installation."}</p></ServiceSection>
    <ServiceSection title="Photo imports"><p>You choose which photos 7book can import each time.</p><Link className="quiet button" href="/photos?add=1#add-photos">Import photos</Link></ServiceSection>
    <ServiceSection title="Google Calendar">
      <p>Use a Calendar export (.ics) to help 7book find places. Add a newer export when you want to include changes.</p>
      <Link className="quiet button" href={`/place-details?${new URLSearchParams({ return: detailsReturn })}`}>Add place details</Link>
    </ServiceSection>
    <p><Link href="/contact">Contact support</Link> for account connection or recovery help.</p>
  </ServicePage>;
}
