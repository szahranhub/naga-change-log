import { redirect, type LoaderFunctionArgs } from "react-router";

// The old Sync status page now lives in Settings.
export function loader({ request }: LoaderFunctionArgs) {
  const url = new URL(request.url);
  return redirect(`/app/settings${url.search}`);
}
