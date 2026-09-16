import type * as Monaco from "monaco-editor";
import type { Plugin } from "prettier";
import * as prettier from "prettier/standalone";
import * as parserPhp from "@prettier/plugin-php/standalone";
import * as parserHtml from "prettier/plugins/html";
import * as parserBabel from "prettier/plugins/babel";
import * as parserEstree from "prettier/plugins/estree";
import * as parserPostcss from "prettier/plugins/postcss";
import * as parserTypescript from "prettier/plugins/typescript";
import * as parserMarkdown from "prettier/plugins/markdown";
import * as parserYaml from "prettier/plugins/yaml";
import beautify from "js-beautify";
import { format as formatSql } from "sql-formatter";
import { notify } from "@/lib/toast";

function getPlugin(mod: unknown): Plugin {
  if (mod && typeof mod === "object" && "default" in mod && (mod as { default: Plugin }).default) {
    return (mod as { default: Plugin }).default;
  }
  return mod as Plugin;
}

const phpPlugin = getPlugin(parserPhp);
const htmlPlugin = getPlugin(parserHtml);
const babelPlugin = getPlugin(parserBabel);
const estreePlugin = getPlugin(parserEstree);
const postcssPlugin = getPlugin(parserPostcss);
const typescriptPlugin = getPlugin(parserTypescript);
const markdownPlugin = getPlugin(parserMarkdown);
const yamlPlugin = getPlugin(parserYaml);

export interface FormatOptions {
  tabSize?: number;
  insertSpaces?: boolean;
}

/**
 * Formats PHP code using Prettier with the official PHP plugin.
 * Formats both PHP code (classes, functions, arrays, logic) and HTML markup (tags, tables, forms) seamlessly.
 */
async function formatPhp(content: string, options: FormatOptions = {}): Promise<string> {
  const tabSize = options.tabSize || 2;
  const useTabs = options.insertSpaces === false;
  const indentChar = useTabs ? "\t" : " ";

  // 1. Prepare content: normalize short tags `<?` (that aren't `<?php`, `<?=`, or `<?xml`)
  let prepContent = content;
  const hasPhpTag = /<\?(php|=|xml)?/i.test(content);
  let wrappedWithPhpTag = false;

  if (!hasPhpTag && content.trim().length > 0) {
    prepContent = "<?php\n" + content;
    wrappedWithPhpTag = true;
  } else {
    // Replace leading short tag `<?` with `<?php`
    prepContent = prepContent.replace(/^<\?(?!php|=|xml)(\s*)/i, "<?php$1");
    // Replace inline short tags `<?` with `<?php`
    prepContent = prepContent.replace(/(^|\n|\r\n)[ \t]*<\?(?!php|=|xml)(\s+)/gi, "$1<?php$2");
  }

  // 2. Format PHP AST with Prettier
  let phpFormatted = prepContent;
  try {
    phpFormatted = await prettier.format(prepContent, {
      parser: "php",
      plugins: [phpPlugin],
      tabWidth: tabSize,
      useTabs: useTabs,
      singleQuote: false,
      trailingCommaPHP: true,
      braceStyle: "1tbs",
      phpVersion: "8.2",
    });

    if (wrappedWithPhpTag) {
      phpFormatted = phpFormatted.replace(/^<\?php\s*\n?/, "");
    }
  } catch (err) {
    console.warn("Prettier PHP full format failed, attempting block-level format:", err);
    // If full parse failed, format individual PHP blocks
    const phpBlockRegex = /<\?(?:php|=)?([\s\S]*?)\?>/gi;
    phpFormatted = await replaceAsync(prepContent, phpBlockRegex, async (match, phpBody) => {
      if (!phpBody.trim()) return match;
      try {
        if (match.startsWith("<?=")) return match;
        const res = await prettier.format(`<?php${phpBody}?>`, {
          parser: "php",
          plugins: [phpPlugin],
          tabWidth: tabSize,
          useTabs: useTabs,
          singleQuote: false,
        });
        return res.trim();
      } catch {
        return match;
      }
    });
  }

  // 3. If the file contains HTML markup, format the HTML structure with js-beautify
  const hasHtmlTags = /<\/?(?:html|head|body|div|p|span|a|ul|ol|li|table|tr|td|th|form|input|button|h[1-6]|header|footer|nav|section|article|main|aside|script|style|select|option|label)\b/i.test(
    phpFormatted
  );

  if (hasHtmlTags) {
    return beautify.html(phpFormatted, {
      indent_size: tabSize,
      indent_char: indentChar,
      indent_inner_html: true,
      max_preserve_newlines: 2,
      preserve_newlines: true,
      wrap_line_length: 140,
      end_with_newline: true,
      extra_liners: ["head", "body", "/html"],
      unformatted: ["b", "em", "i", "strong", "code", "span"],
      content_unformatted: ["pre", "textarea"],
      indent_scripts: "normal",
    });
  }

  return phpFormatted;
}

async function replaceAsync(
  str: string,
  regex: RegExp,
  asyncFn: (match: string, ...args: string[]) => Promise<string>
): Promise<string> {
  const promises: Promise<string>[] = [];
  str.replace(regex, (match, ...args) => {
    promises.push(asyncFn(match, ...(args.filter((a): a is string => typeof a === "string"))));
    return match;
  });
  const data = await Promise.all(promises);
  return str.replace(regex, () => data.shift() || "");
}

/**
 * Formats JavaScript / TypeScript / JSON using Prettier.
 */
async function formatJsTsJson(content: string, lang: string, options: FormatOptions = {}): Promise<string> {
  const tabSize = options.tabSize || 2;
  const useTabs = options.insertSpaces === false;

  if (lang === "json") {
    try {
      const parsed = JSON.parse(content);
      return JSON.stringify(parsed, null, tabSize);
    } catch {
      return content;
    }
  }

  try {
    const parser = lang === "typescript" ? "typescript" : "babel";
    return await prettier.format(content, {
      parser,
      plugins: [babelPlugin, estreePlugin, typescriptPlugin],
      tabWidth: tabSize,
      useTabs: useTabs,
      semi: true,
      singleQuote: false,
    });
  } catch {
    return beautify.js(content, {
      indent_size: tabSize,
      indent_char: useTabs ? "\t" : " ",
      max_preserve_newlines: 2,
      preserve_newlines: true,
      space_in_paren: false,
      space_before_conditional: true,
      end_with_newline: true,
    });
  }
}

/**
 * Formats HTML / Vue / Svelte / XML.
 */
async function formatHtmlLike(content: string, options: FormatOptions = {}): Promise<string> {
  const tabSize = options.tabSize || 2;
  const useTabs = options.insertSpaces === false;

  try {
    return await prettier.format(content, {
      parser: "html",
      plugins: [htmlPlugin, babelPlugin, estreePlugin, postcssPlugin],
      tabWidth: tabSize,
      useTabs: useTabs,
    });
  } catch {
    return beautify.html(content, {
      indent_size: tabSize,
      indent_char: useTabs ? "\t" : " ",
      indent_inner_html: true,
      max_preserve_newlines: 2,
      preserve_newlines: true,
      wrap_line_length: 140,
      end_with_newline: true,
      extra_liners: ["head", "body", "/html"],
      unformatted: ["b", "em", "i", "strong", "code", "span"],
      content_unformatted: ["pre", "textarea"],
      indent_scripts: "normal",
    });
  }
}

/**
 * Formats CSS / SCSS / Less.
 */
async function formatCss(content: string, options: FormatOptions = {}): Promise<string> {
  const tabSize = options.tabSize || 2;
  const useTabs = options.insertSpaces === false;

  try {
    return await prettier.format(content, {
      parser: "css",
      plugins: [postcssPlugin],
      tabWidth: tabSize,
      useTabs: useTabs,
    });
  } catch {
    return beautify.css(content, {
      indent_size: tabSize,
      indent_char: useTabs ? "\t" : " ",
      max_preserve_newlines: 2,
      preserve_newlines: true,
      end_with_newline: true,
    });
  }
}

/**
 * Formats Markdown / YAML.
 */
async function formatMarkdownOrYaml(content: string, lang: string, options: FormatOptions = {}): Promise<string> {
  const tabSize = options.tabSize || 2;
  const useTabs = options.insertSpaces === false;

  try {
    const parser = lang === "yaml" || lang === "yml" ? "yaml" : "markdown";
    const plugins = parser === "yaml" ? [yamlPlugin] : [markdownPlugin, htmlPlugin];
    return await prettier.format(content, {
      parser,
      plugins,
      tabWidth: tabSize,
      useTabs: useTabs,
    });
  } catch {
    return content;
  }
}

/**
 * Formats SQL queries with structured clauses and uppercase keywords.
 */
function formatSqlQuery(content: string, options: FormatOptions = {}): string {
  try {
    return formatSql(content, {
      language: "mysql",
      tabWidth: options.tabSize || 2,
      useTabs: options.insertSpaces === false,
      keywordCase: "upper",
      dataTypeCase: "upper",
      functionCase: "upper",
      linesBetweenQueries: 2,
    });
  } catch {
    try {
      return formatSql(content, {
        language: "sql",
        tabWidth: options.tabSize || 2,
        useTabs: options.insertSpaces === false,
        keywordCase: "upper",
      });
    } catch {
      return content;
    }
  }
}

/**
 * Formats the active document using Prettier (with official PHP plugin), sql-formatter, and js-beautify.
 */
export async function formatActiveDocument(
  editor: Monaco.editor.ICodeEditor | Monaco.editor.IStandaloneCodeEditor
): Promise<boolean> {
  const model = editor.getModel();
  if (!model) return false;

  const originalText = model.getValue();
  const lang = model.getLanguageId().toLowerCase();
  const modelOptions = model.getOptions();
  const options: FormatOptions = {
    tabSize: modelOptions.tabSize || 2,
    insertSpaces: modelOptions.insertSpaces,
  };

  try {
    let formattedText = originalText;

    const uriPath = model.uri.path.toLowerCase();
    const isPhp =
      lang === "php" ||
      lang === "phtml" ||
      lang === "blade" ||
      uriPath.endsWith(".php") ||
      uriPath.endsWith(".phtml") ||
      uriPath.endsWith(".blade.php") ||
      originalText.startsWith("<?") ||
      originalText.includes("<?php");

    if (isPhp) {
      formattedText = await formatPhp(originalText, options);
    } else if (lang === "sql") {
      formattedText = formatSqlQuery(originalText, options);
    } else if (lang === "javascript" || lang === "typescript" || lang === "json") {
      formattedText = await formatJsTsJson(originalText, lang, options);
    } else if (lang === "html" || lang === "htm" || lang === "vue" || lang === "svelte") {
      formattedText = await formatHtmlLike(originalText, options);
    } else if (lang === "css" || lang === "scss" || lang === "less") {
      formattedText = await formatCss(originalText, options);
    } else if (lang === "markdown" || lang === "md" || lang === "yaml" || lang === "yml") {
      formattedText = await formatMarkdownOrYaml(originalText, lang, options);
    } else {
      // Fallback: try Monaco's built-in action
      const formatAction = editor.getAction("editor.action.formatDocument");
      if (formatAction) {
        await formatAction.run();
        const currentText = model.getValue();
        if (currentText !== originalText) {
          notify.success("Document formatted.");
          return true;
        }
      }
      formattedText = await formatPhp(originalText, options);
    }

    if (formattedText && formattedText !== originalText) {
      const fullRange = model.getFullModelRange();
      editor.pushUndoStop();
      editor.executeEdits("format-document", [
        {
          range: fullRange,
          text: formattedText,
        },
      ]);
      editor.pushUndoStop();
      notify.success("Document formatted.");
      return true;
    } else {
      notify.info("Document is already formatted.");
      return true;
    }
  } catch (err) {
    console.error("Failed to format document:", err);
    notify.error("Failed to format document.");
    return false;
  }
}
