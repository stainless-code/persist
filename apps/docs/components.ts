import { defineComponents } from "blume";

import Footer from "./components/blume/Footer.astro";
import Header from "./components/blume/Header.astro";
import MobileMenu from "./components/blume/MobileMenu.astro";
import Pagination from "./components/blume/Pagination.astro";
import FaqSection from "./components/seo/FaqSection.astro";

export default defineComponents({
  layout: { Footer, Header, MobileNav: MobileMenu, Pagination },
  mdx: { FaqSection },
});
