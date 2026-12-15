import { Category } from "../models/Category.js";
import { Post } from "../models/Post.js";
import { badRequest, conflict, notFound } from "../utils/httpError.js";
import { slugify } from "../utils/slug.js";
import { revalidateFrontend } from "../utils/revalidate.js";
import { audit } from "../services/adminSecurity.js";
import { hasPermission } from "../middleware/auth.js";

const WRITABLE = ["slug", "name", "tagline", "order", "featured", "featuredOrder"];

function pick(body) {
  if (!body || typeof body !== "object") throw badRequest("Request body must be a JSON object");
  return Object.fromEntries(WRITABLE.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
}

/** The post editor and filters only need labels and slugs. */
export async function listPostCategories(_req, res) {
  const data = await Category.find().sort({ order: 1, name: 1 }).select("slug name -_id").lean();
  res.json({ data });
}

/** GET /api/blog/categories. Only category managers see totals including drafts. */
export async function listCategories(req, res) {
  const includeTotals = hasPermission(req.admin, "blogs.view");
  const [categories, rows] = await Promise.all([
    Category.find().sort({ order: 1, name: 1 }),
    Post.aggregate([
      ...(!includeTotals ? [{ $match: { status: "published" } }] : []),
      {
        $group: {
          _id: "$category",
          count: { $sum: { $cond: [{ $eq: ["$status", "published"] }, 1, 0] } },
          total: { $sum: 1 },
        },
      },
    ]),
  ]);
  const counts = new Map(rows.map((r) => [r._id, r]));
  res.json({
    data: categories.map((c) => {
      const { count = 0, total = 0 } = counts.get(c.slug) ?? {};
      return { ...c.toJSON(), count, ...(includeTotals ? { total } : {}) };
    }),
  });
}

/** GET /api/blog/categories/:slug */
export async function getCategory(req, res) {
  const category = await Category.findOne({ slug: req.params.slug });
  if (!category) throw notFound("Category not found");
  const count = await Post.countDocuments({ category: category.slug, status: "published" });
  res.json({ data: { ...category.toJSON(), count } });
}

/** POST /api/blog/categories */
export async function createCategory(req, res) {
  const fields = pick(req.body);
  if (!fields.slug && fields.name) fields.slug = slugify(fields.name);
  const category = await Category.create(fields);
  await audit(req, "categories", "category_created", "Created blog category", { entity: category.id, metadata: { slug: category.slug } });
  revalidateFrontend();
  res.status(201).json({ data: category });
}

/** PATCH|PUT /api/blog/categories/:slug — renaming the slug moves its posts along. */
export async function updateCategory(req, res) {
  const category = await Category.findOne({ slug: req.params.slug });
  if (!category) throw notFound("Category not found");

  const oldSlug = category.slug;
  category.set(pick(req.body));
  await category.save();
  if (category.slug !== oldSlug) await Post.updateMany({ category: oldSlug }, { $set: { category: category.slug }, $inc: { __v: 1 } });
  await audit(req, "categories", "category_updated", "Updated blog category", { entity: category.id, metadata: { oldSlug, slug: category.slug } });

  revalidateFrontend();
  res.json({ data: category });
}

/** DELETE /api/blog/categories/:slug — refused while posts still use it. */
export async function deleteCategory(req, res) {
  const category = await Category.findOne({ slug: req.params.slug });
  if (!category) throw notFound("Category not found");

  const inUse = await Post.countDocuments({ category: category.slug });
  if (inUse) throw conflict(`${inUse} post(s) still belong to this category; move or delete them first`);

  await category.deleteOne();
  await audit(req, "categories", "category_deleted", "Deleted blog category", { entity: category.id, metadata: { slug: category.slug } });
  revalidateFrontend();
  res.status(204).end();
}
