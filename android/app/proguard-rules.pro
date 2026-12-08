# Keep JavascriptInterface methods intact
-keepattributes *Annotation*
-keepclassmembers class com.moonbeam.reader.** {
    @android.webkit.JavascriptInterface <methods>;
}
