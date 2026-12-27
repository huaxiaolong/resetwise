import { handleSchedule } from '@vercel/schedules';
import { collectAnnouncements } from '../reset-collector.mjs';
import { publishHistory } from '../reset-history.mjs';

export const POST = handleSchedule(async () => {
  const added = await publishHistory({ collect: collectAnnouncements });
  console.log('Added reset announcements:', added);
});
