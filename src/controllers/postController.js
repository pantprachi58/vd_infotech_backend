import { Category } from "../models/Category.js";
import { POST_STATUSES, Post } from "../models/Post.js";
import { countWords, normaliseBlocks, readMinutesFor } from "../utils/blocks.js";
import { badRequest, notFound } from "../utils/httpError.js";
import { slugify } from "../utils/slug.js";
import { revalidateFrontend } from "../utils/revalidate.js";
import { assertPermission, hasPermission } from "../middleware/auth.js";
import { audit } from "../services/adminSecurity.js";
import { auditPage } from "./adminManagementController.js";

const WRITABLE = [
  "slug", "title", "category", "excerpt", "summary", "image", "author",
  "date", "blocks", "readMinutes", "metaTitle", "metaDescription",
];

// Newest first; among posts on the same day, the one added last comes first.
const NEWEST_FIRST = { date: -1, _id: -1 };
const MAX_LIMIT = 100;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Copies the writable fields, normalising the body and its derived counts. */
async function buildFields(body, { creating }) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest("Request body must be a JSON object");
  const fields = Object.fromEntries(WRITABLE.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));

  if (creating && !fields.slug && fields.title) fields.slug = slugify(fields.title);

  if (fields.category !== undefined) {
    const exists = await Category.exists({ slug: String(fields.category).toLowerCase() });
    if (!exists) throw badRequest(`Unknown category "${fields.category}"`);
  }

  if (fields.summary !== undefined) {
    if (fields.summary !== null && !(Array.isArray(fields.summary) && fields.summary.every((s) => typeof s === "string"))) {
      throw badRequest("summary must be an array of strings");
    }
    fields.summary = fields.summary?.length ? fields.summary : undefined;
  }

  if (fields.blocks !== undefined) {
    try {
      fields.blocks = normaliseBlocks(fields.blocks);
    } catch (err) {
      throw badRequest(err.message);
    }
    fields.words = countWords(fields.blocks);
    // An explicit readMinutes wins; otherwise derive it from the body.
    if (body.readMinutes === undefined) fields.readMinutes = readMinutesFor(fields.words);
  }

  return fields;
}

/**
 * GET /api/blog/posts
 *   ?category=slug  ?search=text  ?page=1  ?limit=20 (0 = every post)
 *   ?include=blocks (bodies are left out of listings by default)
 *   ?status=published|draft|all  (draft/all need the admin key)
 */
export async function listPosts(req, res) {
  const { category, search, include } = req.query;
  const admin = req.admin;

  const status = admin ? req.query.status ?? "all" : "published";
  if (status !== "all" && !POST_STATUSES.includes(status)) throw badRequest(`status must be all or ${POST_STATUSES.join(", ")}`);

  const filter = status === "all" ? {} : { status };
  if (category) filter.category = String(category).toLowerCase();
  if (search) {
    const re = new RegExp(escapeRegex(String(search).trim()), "i");
    filter.$or = [{ title: re }, { excerpt: re }];
  }

  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const rawLimit = Number.parseInt(req.query.limit, 10);
  const limit = Number.isNaN(rawLimit) ? 20 : rawLimit === 0 ? 0 : Math.min(Math.max(rawLimit, 1), MAX_LIMIT);

  let query = Post.find(filter).sort(NEWEST_FIRST);
  if (include !== "blocks") query = query.select("-blocks");
  if (limit) query = query.skip((page - 1) * limit).limit(limit);

  const [posts, total] = await Promise.all([query, Post.countDocuments(filter)]);
  res.json({
    data: posts,
    meta: { total, page: limit ? page : 1, limit, pages: limit ? Math.ceil(total / limit) : 1 },
  });
}

/** GET /api/blog/posts/:slug  (?category=slug must match when given) */
export async function getPost(req, res) {
  const filter = { slug: req.params.slug };
  if (!req.admin) filter.status = "published";
  if (req.query.category) filter.category = String(req.query.category).toLowerCase();

  const post = await Post.findOne(filter);
  if (!post) throw notFound("Post not found");
  res.json({ data: post });
}

const workflow = {
  draft: { from: ["unsubmitted", "pending", "approved", "published"], permission: "blogs.draft" },
  pending: { from: ["unsubmitted", "draft"], permission: "blogs.review" },
  approved: { from: ["pending"], permission: "blogs.approve" },
  published: { from: ["approved"], permission: "blogs.publish" },
};

function changeStatus(post, status, admin) {
  if (status === undefined || status === post.status) return;
  if (typeof status !== "string" || !Object.hasOwn(workflow, status) || !workflow[status].from.includes(post.status)) {
    throw badRequest("This blog status transition is not allowed");
  }
  const unpublish = post.status === "published" && status === "draft";
  assertPermission(admin, unpublish ? "blogs.publish" : workflow[status].permission);
  if (["pending", "published"].includes(status) && !post.blocks.length) throw badRequest("Add blog content before submitting or publishing");
  if (status === "published") post.publishedAt = new Date();
  post.status = status;
}

function writeResult(req, post) {
  return hasPermission(req.admin, "blogs.view") ? post : { id: post.id, slug: post.slug, status: post.status };
}

/** POST /api/blog/posts */
export async function createPost(req, res) {
  const post = new Post({ ...await buildFields(req.body, { creating: true }), status: "unsubmitted" });
  changeStatus(post, req.body.status, req.admin);
  await post.save();
  await audit(req, "blogs", "blog_created", "Created blog", { entity: post.id, metadata: { slug: post.slug, status: post.status } });
  revalidateFrontend();
  res.status(201).json({ data: writeResult(req, post) });
}

/** PATCH|PUT /api/blog/posts/:slug — only the fields sent are changed. */
export async function updatePost(req, res) {
  const post = await Post.findOne({ slug: req.params.slug });
  if (!post) throw notFound("Post not found");

  const previousStatus = post.status;
  const fields = await buildFields(req.body, { creating: false });
  post.set(fields);
  const contentChanges = post.modifiedPaths();
  if (contentChanges.length) {
    assertPermission(req.admin, "blogs.edit");
    if (previousStatus === "published" && req.body.status !== "draft") assertPermission(req.admin, "blogs.publish");
    if (["pending", "approved"].includes(previousStatus)) post.status = "unsubmitted";
  }
  const status = req.body.status === previousStatus && post.status !== previousStatus ? undefined : req.body.status;
  changeStatus(post, status, req.admin);
  await post.save();
  if (contentChanges.length || previousStatus !== post.status) {
    const type = previousStatus === post.status ? "blog_edited" : `blog_${post.status}`;
    await audit(req, "blogs", type, contentChanges.length ? "Updated blog content" : "Changed blog status", {
      entity: post.id, metadata: { slug: post.slug, from: previousStatus, status: post.status, fields: contentChanges },
    });
  }
  revalidateFrontend();
  res.json({ data: writeResult(req, post) });
}

/** DELETE /api/blog/posts/:slug */
export async function deletePost(req, res) {
  const post = await Post.findOneAndDelete({ slug: req.params.slug });
  if (!post) throw notFound("Post not found");
  await audit(req, "blogs", "blog_deleted", "Deleted blog", { entity: post.id, metadata: { slug: post.slug } });
  revalidateFrontend();
  res.status(204).end();
}

export async function postHistory(req, res) {
  const post = await Post.findOne({ slug: req.params.slug }).select("_id");
  if (!post) throw notFound("Post not found");
  return auditPage(req, res, { module: "blogs", entity: post.id });
}
