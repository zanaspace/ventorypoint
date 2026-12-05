import { PutawayClient } from "./putaway-client";

export default async function PutawayPage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const searchParams = await props.searchParams;
  const task = typeof searchParams?.task === "string" ? searchParams.task : null;
  return <PutawayClient initialTaskId={task} />;
}
