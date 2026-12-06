import { t as tr } from './i18n.js';

// Both the question and the PDF may identify a figure. Captions are often the
// only part of a circuit or a plot that PDF text extraction can see.
const visual = /图题|题图|如图|见图|看图|电路|接线|波形|示意图|曲线图|图表|这张图|图中|图\s*\d|\b(?:fig(?:ure)?\.?\s*\d|figures?|diagrams?|circuits?|schematics?|plots?|graphs?|charts?|waveforms?)\b/i;
const exercise = /(?:这|该|本|道|第\s*\d+)题|求解|解题|做题|怎么做|怎么解|\b(?:solve|exercise|problem)\b/i;
const explainPage = /本页|这一?页|当前页|讲讲|讲解|解释一下|帮我看看|\b(?:this page|explain this|walk me through)\b/i;
const label = /(?:图题|题图|图|例题?|习题|题号|题|fig(?:ure)?\.?|diagram|exercise|problem|example)\s*[:#：]?\s*(\d+(?:\s*[.\-–]\s*\d+){0,4})|第\s*(\d+)\s*题/i;
const comparable = text => String(text).normalize('NFKC').replace(/\s+/g, '').replace(/[–－]/g, '-');

function referencedNumber(question) {
  const q = question.normalize('NFKC');
  const match = label.exec(q);
  if (match) return comparable(match[1] || match[2]);
  // An exercise can be identified by its number alone. An ordinary software
  // version such as "Python 3.11.5" should not trigger a textbook search.
  const bare = /(?<![\d.])\d+\.\d+\.\d+(?![\d.])/.exec(q);
  return bare && (exercise.test(q) || /^[\s\d.?？]+$/.test(q)) ? bare[0] : '';
}

export function refersToPdfFigure(question) {
  return !!referencedNumber(question) || /如图|见图|看图|图中|题图|图题|这(?:张图|道题|个图)|(?:题目|教材|原文|PDF)(?:中|上|里)的图|\b(?:this|that|the attached) (?:figure|diagram|circuit|exercise)\b/i.test(question);
}

export async function verrePageEvidence({ question, selectedText = '', page, explicitPage, visibleDocument, namedDocument, reader, search, hasUserImage }) {
  const number = referencedNumber(question);
  const digits = number.replace(/[.]/g, '\\.');
  const numbered = number && (/[.-]/.test(number)
    ? new RegExp('(?<![\\d.])' + digits + '(?!\\d|[.-]\\d)')
    : new RegExp('(?:图题|题图|图|例题?|习题|题号|题|fig(?:ure)?\\.?|diagram|exercise|problem|example)[:#]?' + digits + '(?!\\d|[.-]\\d)|第' + digits + '题', 'i'));
  const useUserImageOnly = hasUserImage && !explicitPage && !namedDocument && !/对照|对比|比较|\b(?:compare|alongside|against)\b/i.test(question);
  let text = await reader.getPageText(page);
  let located = !number || numbered.test(comparable(text));
  if (!located && !explicitPage && !useUserImageOnly) {
    const result = await search(number, row => numbered.test(comparable(row.text)) ? { page: row.page } : null);
    if (result.hits.length === 1 && result.complete) {
      page = result.hits[0].page;
      text = await reader.getPageText(page);
      located = true;
    } else if (!visibleDocument) {
      throw new Error(tr('无法定位题图 {0}，请指定 PDF 页码或附上题图。', number));
    }
  }
  const scan = !text.trim() || /\(cid:\d+\)|\uFFFD{2,}/.test(text);
  // Vector drawings can have neither an image object nor a caption. Include
  // the rendered page for exercise questions even when its text looks complete.
  const needsImage = scan || !!number || visual.test(question) || exercise.test(question) || visual.test(selectedText)
    || (visual.test(text) && explainPage.test(question));
  const image = needsImage && !useUserImageOnly
    ? (await reader.capturePageImage(page, { maxDim: 1800, quality: .9 }))?.dataUrl : '';
  if (needsImage && !useUserImageOnly && !image) throw new Error(tr('无法读取 PDF 页面，请重试。'));
  return { page, text, image, number, located };
}
