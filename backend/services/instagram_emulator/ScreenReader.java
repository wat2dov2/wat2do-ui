package io.wat2do;

import android.app.UiAutomation;
import android.graphics.Point;
import android.graphics.Rect;
import android.os.Bundle;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.concurrent.TimeoutException;

/**
 * Prints the active window's accessibility tree each time a line arrives on stdin.
 *
 * <p>It is `uiautomator dump` kept running: that command starts a new runtime and
 * connects to Android's accessibility service for every read, which takes seconds, while
 * this process connects once and reads in a fraction of that. It runs under app_process
 * with /system/framework/uiautomator.jar on its class path and calls the same classes
 * `uiautomator dump` does, so it prints the same XML for the same window: the active
 * one, never the keyboard or a window behind a dialog.
 *
 * <p>Android's XML writer refuses text with half an emoji, which Instagram makes when it cuts
 * a long text short ("... more"), and `uiautomator dump` then dies. This reader writes such a
 * screen itself ({@code tree}), with a replacement character for the half.
 *
 * <p>Arguments: how long in milliseconds the screen must go without a change before it
 * is read, the longest wait for that in milliseconds (a screen that never settles, such
 * as a playing video, is then read as it is), and the file the dump goes through.
 * A line with only the end marker follows every read, and the first one says it is ready.
 *
 * <p>A line "set VIEW_ID FILE" instead sets the text of the active window's field with that
 * view ID to the UTF-8 text in FILE (what `adb shell input text` cannot type, such as a
 * caption with emoji) and prints "set" or "missing" before the end marker.
 */
public final class ScreenReader {
    private static final String END = "<<wat2do-screen-end>>";

    private ScreenReader() {}

    // Display.getRealSize is what `uiautomator dump` itself uses for the screen size.
    @SuppressWarnings("deprecation")
    public static void main(String[] args) throws Exception {
        long quietMillis = Long.parseLong(args[0]);
        long waitMillis = Long.parseLong(args[1]);
        File dump = new File(args[2]);

        Class<?> shell = Class.forName("com.android.uiautomator.core.UiAutomationShellWrapper");
        Object wrapper = shell.getConstructor().newInstance();
        shell.getMethod("connect").invoke(wrapper);
        try {
            // Like `uiautomator dump` without --compressed: unimportant views are read too.
            shell.getMethod("setCompressedLayoutHierarchy", boolean.class).invoke(wrapper, false);
            UiAutomation automation =
                    (UiAutomation) shell.getMethod("getUiAutomation").invoke(wrapper);
            Method dumpWindow =
                    Class.forName("com.android.uiautomator.core.AccessibilityNodeInfoDumper")
                            .getMethod(
                                    "dumpWindowToFile",
                                    AccessibilityNodeInfo.class,
                                    File.class,
                                    int.class,
                                    int.class,
                                    int.class);
            Object displays =
                    Class.forName("android.hardware.display.DisplayManagerGlobal")
                            .getMethod("getInstance")
                            .invoke(null);
            Method realDisplay = displays.getClass().getMethod("getRealDisplay", int.class);

            PrintStream out = System.out;
            BufferedReader requests = new BufferedReader(new InputStreamReader(System.in));
            out.println(END);
            out.flush();
            String request;
            while ((request = requests.readLine()) != null) {
                if (request.startsWith("set ")) {
                    String[] parts = request.split(" ", 3);
                    out.println(setText(automation, parts[1], new File(parts[2])));
                    out.println(END);
                    out.flush();
                    continue;
                }
                try {
                    automation.waitForIdle(quietMillis, waitMillis);
                } catch (TimeoutException ignored) {
                    // The screen kept changing; it is read as it is now.
                }
                AccessibilityNodeInfo root = automation.getRootInActiveWindow();
                if (root != null) {
                    Display display =
                            (Display) realDisplay.invoke(displays, Display.DEFAULT_DISPLAY);
                    Point size = new Point();
                    display.getRealSize(size);
                    dump.delete();
                    try {
                        dumpWindow.invoke(
                                null, root, dump, display.getRotation(), size.x, size.y);
                        if (dump.exists()) {
                            out.write(Files.readAllBytes(dump.toPath()));
                            out.println();
                        }
                    } catch (InvocationTargetException refused) {
                        if (!(refused.getCause() instanceof IllegalArgumentException)) {
                            throw refused;
                        }
                        String tree = tree(root, display.getRotation(), size);
                        out.write(tree.getBytes(StandardCharsets.UTF_8));
                        out.println();
                    }
                }
                out.println(END);
                out.flush();
            }
        } finally {
            shell.getMethod("disconnect").invoke(wrapper);
        }
    }

    /** The tree as `uiautomator dump` writes it, with the attributes the Mac reads. */
    private static String tree(AccessibilityNodeInfo root, int rotation, Point size) {
        StringBuilder xml = new StringBuilder("<?xml version='1.0' encoding='UTF-8' ?>");
        xml.append("<hierarchy rotation=\"").append(rotation).append("\">");
        writeNode(xml, root, new Rect(0, 0, size.x, size.y));
        return xml.append("</hierarchy>").toString();
    }

    private static void writeNode(StringBuilder xml, AccessibilityNodeInfo node, Rect screen) {
        xml.append("<node");
        writeAttribute(xml, "text", node.getText());
        writeAttribute(xml, "resource-id", node.getViewIdResourceName());
        writeAttribute(xml, "class", node.getClassName());
        writeAttribute(xml, "package", node.getPackageName());
        writeAttribute(xml, "content-desc", node.getContentDescription());
        Rect bounds = new Rect();
        node.getBoundsInScreen(bounds);
        bounds.intersect(screen);
        writeAttribute(xml, "bounds", bounds.toShortString());
        xml.append(">");
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            // The dump leaves out what is not on the screen too.
            if (child != null && child.isVisibleToUser()) {
                writeNode(xml, child, screen);
            }
        }
        xml.append("</node>");
    }

    private static void writeAttribute(StringBuilder xml, String name, CharSequence value) {
        xml.append(' ').append(name).append("=\"");
        if (value != null) {
            // Reads a whole emoji as one code point and half of one as a surrogate.
            value.codePoints().forEach(point -> writeCharacter(xml, point));
        }
        xml.append('"');
    }

    private static void writeCharacter(StringBuilder xml, int point) {
        boolean surrogate = point >= 0xD800 && point <= 0xDFFF;
        boolean control = point < 0x20 && point != '\t' && point != '\n' && point != '\r';
        if (surrogate || control || point == 0xFFFE || point == 0xFFFF) {
            xml.append('\uFFFD');
        } else if (point == '&' || point == '<' || point == '"' || point < 0x20) {
            // A line break in an attribute reads back as a space unless it is a reference.
            xml.append("&#").append(point).append(';');
        } else {
            xml.appendCodePoint(point);
        }
    }

    private static String setText(UiAutomation automation, String viewId, File text)
            throws Exception {
        AccessibilityNodeInfo root = automation.getRootInActiveWindow();
        if (root == null) {
            return "missing";
        }
        List<AccessibilityNodeInfo> fields = root.findAccessibilityNodeInfosByViewId(viewId);
        if (fields.isEmpty()) {
            return "missing";
        }
        Bundle arguments = new Bundle();
        arguments.putCharSequence(
                AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                new String(Files.readAllBytes(text.toPath()), StandardCharsets.UTF_8));
        boolean done =
                fields.get(0).performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments);
        return done ? "set" : "missing";
    }
}
