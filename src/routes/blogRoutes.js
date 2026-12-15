import express, { Router } from "express";
import { requireAccess } from "../middleware/auth.js";
import {
  createCategory, deleteCategory, getCategory, listCategories, listPostCategories, updateCategory,
} from "../controllers/categoryController.js";
import { createPost, deletePost, getPost, listPosts, postHistory, updatePost } from "../controllers/postController.js";
import { getStats } from "../controllers/statsController.js";
import { MAX_UPLOAD_BYTES, deleteUpload, listUploads, uploadImage } from "../controllers/uploadController.js";

const router = Router();
const categories = requireAccess("categories.manage");
const media = requireAccess("media.manage");
const readCategories = requireAccess("categories.manage", { publicRead: true });
const readPosts = requireAccess("blogs.view", { publicRead: true });

router.get("/stats", requireAccess("blogs.view"), getStats);
router.route("/uploads").get(media).post(media, express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), uploadImage);
router.delete("/uploads/:file", media, deleteUpload);
router.route("/categories").get(readCategories, listCategories).post(categories, createCategory);
router.route("/categories/:slug").get(readCategories, getCategory).put(categories, updateCategory).patch(categories, updateCategory).delete(categories, deleteCategory);
router.get("/post-categories", requireAccess(["blogs.view", "blogs.create", "blogs.edit"]), listPostCategories);
router.get("/posts/:slug/history", requireAccess("blogs.history"), postHistory);
router.route("/posts").get(readPosts, listPosts).post(requireAccess("blogs.create"), createPost);

const update = requireAccess(["blogs.edit", "blogs.draft", "blogs.review", "blogs.approve", "blogs.publish"]);
router.route("/posts/:slug").get(readPosts, getPost).put(update, updatePost).patch(update, updatePost)
  .delete(requireAccess("blogs.delete"), deletePost);

export default router;
