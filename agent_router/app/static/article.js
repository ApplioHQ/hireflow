"use strict";

// A render may outlive the viewer. Reopening the same article follows the original request.
const mediaJobs = new Map();
const articleFormats = {png:"Image · PNG", gif:"Loop · GIF", mp4:"Video · MP4"};

function canPublishPost(post) {
  return Boolean(marketingStatus.credentials?.[post.channel] &&
    (!post.data.media || (post.channel === "devto" && post.data.media_host)));
}

function articleMedia(post, editable) {
  const {media, status} = post.data;
  if (!["devto","indiehackers"].includes(post.channel) || (!editable && !media)) return "";
  const job = mediaJobs.get(post.chatId);
  const source = media && "/api/marketing/media?" + new URLSearchParams({chat_id: post.chatId, id: media.id});
  const download = media && `applio-${post.channel}-${media.id.slice(0,8)}.${media.format}`;
  const fmt = post.mediaOptions?.format || media?.format || "png";
  const theme = post.mediaOptions?.theme || media?.theme || "paper";
  const subject = post.mediaOptions?.subject || media?.subject || "auto";
  const focus = post.mediaOptions?.focus ?? media?.focus ?? "";
  const isVideo = media?.format === "mp4";
  const manual = !canPublishPost(post);
  const caption = !media ? "Hermes picks the artwork and headline. Motion formats add three short captions." :
    manual ? "Download the file and attach it when posting manually. Approval keeps both the article and file here." :
    `Publishing uploads this file to Cloudinary and ${isVideo ? "links the video" : "embeds the image"} at the start of your article.`;
  const preview = !media ? "" : `<figure>
    ${isVideo ? `<video controls playsinline preload="metadata" aria-label="${esc(media.alt)}" src="${esc(source)}"></video>`
       : `<img src="${esc(source)}" alt="${esc(media.alt)}">`}
    <figcaption>${esc(media.alt)}</figcaption>
    <div class="article-actions">
      <a class="btn small" href="${esc(source)}" download="${esc(download)}">Download ${media.format.toUpperCase()}</a>
      <button type="button" class="ghost" id="article-alt">Copy alt text</button>
      ${editable && !job ? '<button type="button" class="ghost" id="article-remove">Remove</button>' : ""}
    </div>
  </figure>`;
  const note = status === "approved" ? " Changing media returns this article to Drafts for review." : "";
  return `<section class="article-media" aria-label="Article media">
    ${preview}
    ${job ? `<div class="article-busy" role="status"><span class="spinner"></span>${job.removing ? "Removing attachment…" : "Hermes is creating your visual. You can leave this page."}</div>` :
      editable ? `<details ${!media || post.mediaError ? "open" : ""}>
        <summary>${glyph("preview",17)} ${media ? "Replace media" : "Create media with Hermes"}</summary>
        <div class="article-options">
          <select id="article-format" aria-label="Format">
            ${Object.entries(articleFormats).map(([value,label]) => `<option value="${value}" ${fmt===value?"selected":""}>${label}${value==="png"?"":" · 8s"}</option>`).join("")}
          </select>
          <select id="article-theme" aria-label="Color theme">
            <option value="ink" ${theme==="ink"?"selected":""}>Midnight</option>
            <option value="paper" ${theme==="paper"?"selected":""}>Paper</option>
          </select>
          <select id="article-subject" aria-label="Illustration">
            ${Object.entries({auto:"Auto artwork",computer:"Computer",typewriter:"Typewriter",files:"Filing cabinet",phone:"Telephone"})
              .map(([key,label])=>`<option value="${key}" ${key===subject?"selected":""}>${label}</option>`).join("")}
          </select>
          <input type="text" id="article-focus" aria-label="Visual focus" maxlength="240" placeholder="What should it explain? (optional)" value="${esc(focus)}">
          <button type="button" id="article-generate" class="btn small">${media ? "Replace" : "Generate"}</button>
        </div>
        ${post.mediaError ? `<p class="article-error" role="alert">${esc(post.mediaError)}</p>` : ""}
      </details>
      <p>${esc(caption+note)}</p>` : ""}
  </section>`;
}

async function changeArticleMedia(post, removing) {
  if (post.pending || mediaJobs.has(post.chatId)) return;
  const old = post.data.media;
  const options = {format:$("#article-format").value, theme:$("#article-theme").value,
    subject:$("#article-subject").value, focus:$("#article-focus").value.trim()};
  if (old && !confirm(removing ? "Remove the attached file from this article?" : "Replace this attachment once the new visual is ready?")) return;
  post.mediaOptions = options;
  post.mediaError = "";
  const job = {removing};
  mediaJobs.set(post.chatId, job);
  showPost(post);
  let result, error;
  try {
    result = await api("/api/marketing/media", {...options, chat_id:post.chatId, media_id:old?.id,
      format:removing?"remove":options.format});
  } catch (err) {
    error = err.message;
  } finally {
    mediaJobs.delete(post.chatId);
  }
  if (activePost?.chatId === post.chatId && activePost.data) {
    const current = activePost;
    current.mediaOptions = options;
    current.mediaError = error;
    if (result) {
      current.data = result;
      mktTab = "drafts";
    }
    showPost(current);
    if (result && !removing) $("#mkt-viewer-content").scrollTop = 0;
  } else {
    if (!activePost && !$("#marketing-overlay").hidden) fetchMarketingStatus();
    toast(error || (removing ? "Article media removed." : "Article media ready in Drafts."));
  }
}
