import { readPublished } from '../reset-storage.mjs';
import { announcementResponse } from '../announcement-response.mjs';

export default {
  fetch: request => announcementResponse(request, readPublished),
};
