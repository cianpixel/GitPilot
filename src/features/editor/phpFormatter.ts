/**
 * Advanced PHP & Mixed Template Code Formatter
 * Formats pure PHP files as well as mixed PHP + HTML templates with full syntax awareness.
 */

export interface PhpFormatOptions {
  tabSize?: number;
  insertSpaces?: boolean;
}

/**
 * Formats a pure PHP code snippet (without <?php / ?> tags, or within a single PHP block).
 */
export function formatPhpSnippet(code: string, baseIndentLevel: number = 0, tabSize: number = 2): string {
  const indentStr = " ".repeat(tabSize);
  const lines = code.split("\n");
  const formattedLines: string[] = [];
  let indentLevel = baseIndentLevel;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();

    if (!line) {
      formattedLines.push("");
      continue;
    }

    // Standardize spacing around operators (protecting strings)
    line = formatPhpLineOperators(line);

    // Check if line starts with closing tokens
    const closesBrace = /^}/.test(line);
    const isElse = /^}(?:\s*else|\s*catch|\s*finally)/.test(line) || /^(?:else|elseif|catch|finally)\b/.test(line);
    const isPhpColonClose = /^(?:endif|endforeach|endwhile|endfor|endswitch);/i.test(line);
    const isCase = /^(?:case\b|default:)/.test(line);

    if (closesBrace || isPhpColonClose) {
      indentLevel = Math.max(0, indentLevel - 1);
    } else if (isElse) {
      // else/elseif should be at 1 indent level lower during its declaration if not closed by }
      if (!closesBrace) {
        indentLevel = Math.max(0, indentLevel - 1);
      }
    }

    const currentIndent = indentStr.repeat(Math.max(0, isCase ? Math.max(0, indentLevel - 1) : indentLevel));
    formattedLines.push(currentIndent + line);

    // Check if line opens new blocks
    const openBraces = (line.match(/{/g) || []).length;
    const closeBraces = (line.match(/}/g) || []).length;
    const isPhpColonOpen = /^(?:if|elseif|else|foreach|while|for|switch)\b[^{};]*:\s*(?:\/\/.*|\/\*.*)?$/i.test(line);

    if (isPhpColonOpen) {
      indentLevel++;
    } else if (openBraces > closeBraces) {
      indentLevel += openBraces - closeBraces;
    } else if (isElse && !line.includes("{") && !line.endsWith(":")) {
      indentLevel++;
    } else if (isCase && !line.includes("break;")) {
      indentLevel++;
    }
  }

  return formattedLines.join("\n");
}

/**
 * Normalizes PHP line operator spacing and keywords safely.
 */
function formatPhpLineOperators(line: string): string {
  // If line is a comment, keep as is
  if (line.startsWith("//") || line.startsWith("#") || line.startsWith("/*") || line.startsWith("*")) {
    return line;
  }

  // Split line by string literals to only format code outside strings
  const stringRegex = /(["'])(?:\\(?:\r\n|[\s\S])|(?!\1)[^\\\r\n])*\1/g;
  const parts: { text: string; isString: boolean }[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = stringRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ text: line.substring(lastIndex, match.index), isString: false });
    }
    parts.push({ text: match[0], isString: true });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < line.length) {
    parts.push({ text: line.substring(lastIndex), isString: false });
  }

  const formattedParts = parts.map((part) => {
    if (part.isString) return part.text;
    let s = part.text;

    // Keyword spacing: if(, foreach(, while(, switch(, catch( -> if (, foreach (, etc.
    s = s.replace(/\b(if|foreach|while|for|switch|catch)\s*\(/g, "$1 (");

    // Standardize spacing around binary operators
    s = s.replace(/([^\s!=<>+\-*\/%&|^])\s*(=|==|===|!=|!==|<=|>=|=>|\+=|-=|\*=|\/=|%=|\.=|&&|\|\|)\s*([^\s=])/g, "$1 $2 $3");
    s = s.replace(/\s*(=>)\s*/g, " => ");

    // Spacing after commas (but not in empty params)
    s = s.replace(/,\s*/g, ", ");
    // Semicolon spacing
    s = s.replace(/\s+;/g, ";");

    // Object operator -> (no space around ->)
    s = s.replace(/\s*->\s*/g, "->");
    // Double colon :: (no space around ::)
    s = s.replace(/\s*::\s*/g, "::");

    return s;
  });

  return formattedParts.join("");
}

/**
 * Formats mixed PHP + HTML templates with template-level awareness
 * (e.g. <?php if(...): ?> ... <?php endif; ?>).
 */
export function formatPhpTemplateDocument(content: string, options: PhpFormatOptions = {}): string {
  const tabSize = options.tabSize || 2;
  const indentStr = " ".repeat(tabSize);

  // Normalize line endings
  const rawLines = content.replace(/\r\n/g, "\n").split("\n");
  const formatted: string[] = [];
  let indentLevel = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    let line = rawLine.trim();

    if (!line) {
      formatted.push("");
      continue;
    }

    // Detect standalone PHP opening / closing / control tags
    const isPhpTemplateClose = /^<\?php\s+(?:endif|endforeach|endwhile|endfor|endswitch);?\s*\?>/i.test(line);
    const isPhpTemplateElse = /^<\?php\s+(?:else|elseif\b[^?]*):?\s*\?>/i.test(line);
    const isPhpTemplateOpen = /^<\?php\s+(?:if|foreach|while|for|switch)\b[^?]*:\s*\?>/i.test(line);

    const closesHtmlTag = /^<\/(?:div|section|article|main|nav|header|footer|ul|ol|table|thead|tbody|tr|form|select|fieldset|details|figure|h[1-6]|p|aside|blockquote|table)>/i.test(line);
    const opensHtmlTag = /^<(?:div|section|article|main|nav|header|footer|ul|ol|table|thead|tbody|tr|form|select|fieldset|details|figure|h[1-6]|p|aside|blockquote)\b(?![^>]*\/>)[^>]*>/i.test(line);
    const isHtmlSelfClosing = /<[^>]+(?:\/>|\b(?:br|hr|img|input|meta|link|col|base|source|param)\b[^>]*>)/i.test(line);

    // Decrement indent for closing tags
    if (isPhpTemplateClose || isPhpTemplateElse || closesHtmlTag) {
      indentLevel = Math.max(0, indentLevel - 1);
    }

    // If this is a single inline PHP tag e.g. <?= $var ?> or <?php echo $var; ?>
    if (line.startsWith("<?") && line.endsWith("?>")) {
      const phpContent = line.slice(line.startsWith("<?php") ? 5 : 3, -2).trim();
      const formattedPhp = formatPhpLineOperators(phpContent);
      const prefix = line.startsWith("<?php") ? "<?php " : "<?= ";
      line = `${prefix}${formattedPhp} ?>`;
    } else if (line.startsWith("<?php") && !line.includes("?>")) {
      // Start of multi-line PHP block
      // Format the line as is, and format subsequent PHP lines
      line = formatPhpLineOperators(line);
    } else {
      // Mixed line: format any inline <?php ... ?> or <?= ... ?> expressions
      line = line.replace(/<\?(?:php|=)?\s*([\s\S]*?)\s*\?>/gi, (match, inner) => {
        const isEcho = match.startsWith("<?=");
        const prefix = isEcho ? "<?= " : "<?php ";
        return `${prefix}${formatPhpLineOperators(inner.trim())} ?>`;
      });
    }

    formatted.push(indentStr.repeat(Math.max(0, indentLevel)) + line);

    // Increment indent for opening tags
    if (isPhpTemplateOpen || isPhpTemplateElse) {
      indentLevel++;
    } else if (opensHtmlTag && !isHtmlSelfClosing && !line.includes("</")) {
      indentLevel++;
    }
  }

  return formatted.join("\n");
}
