import { XMLParser } from 'fast-xml-parser';

// Parse local feed content only. Network fetching and normalization arrive in Phase 2.
export function parseFeedXml(xml) {
  if (typeof xml !== 'string' || Buffer.byteLength(xml, 'utf8') > 1_000_000) {
    throw new Error('Feed must be a string smaller than 1 MB');
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('DTD and entity declarations are not allowed');
  const parser = new XMLParser({ ignoreAttributes: false, processEntities: false, parseTagValue: false });
  const parsed = parser.parse(xml);
  if (!parsed?.rss?.channel && !parsed?.feed) throw new Error('Response is not an RSS or Atom feed');
  const items = parsed?.rss?.channel?.item ?? parsed?.feed?.entry ?? [];
  return Array.isArray(items) ? items : [items];
}
