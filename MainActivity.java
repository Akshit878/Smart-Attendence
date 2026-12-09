package com.student.faceattendance;

import android.Manifest;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.view.WindowManager;
import android.widget.Toast;
import java.util.Locale;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private int ttsStatus = -99;
    private int ttsTry = 0;
    private final String[] ENGINES = {null, "com.google.android.tts", "com.samsung.SMT"};

    private void initTts() {
        if (ttsTry >= ENGINES.length) return;
        String engine = ENGINES[ttsTry++];
        if (tts != null) { tts.shutdown(); tts = null; }
        ttsReady = false;
        TextToSpeech.OnInitListener listener = status -> {
            ttsStatus = status;
            if (status == TextToSpeech.SUCCESS) {
                int r = tts.setLanguage(Locale.getDefault());
                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) tts.setLanguage(Locale.US);
                ttsReady = true;
            } else {
                runOnUiThread(this::initTts);
            }
        };
        tts = engine == null ? new TextToSpeech(this, listener) : new TextToSpeech(this, listener, engine);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.CAMERA}, 101);
        }

        this.bridge.getWebView().setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> request.grant(request.getResources()));
            }
        });

        this.bridge.getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
        initTts();
        this.bridge.getWebView().addJavascriptInterface(new CsvExporter(), "AndroidExport");
    }

    @Override
    public void onDestroy() {
        if (tts != null) tts.shutdown();
        super.onDestroy();
    }

    private class CsvExporter {
        @JavascriptInterface
        public void setSecure(final boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            });
        }

        @JavascriptInterface
        public String notifySound() {
            try {
                final int sr = 22050, n = (int) (sr * 0.8);
                short[] buf = new short[n];
                double[][] notes = {{880, 0}, {1318.5, 0.15}};
                for (double[] nt : notes) {
                    int start = (int) (nt[1] * sr), len = (int) (sr * 0.55);
                    for (int i = 0; i < len && start + i < n; i++) {
                        double s = i / (double) sr;
                        double env = Math.min(1.0, s / 0.01) * Math.exp(-6 * s);
                        buf[start + i] += (short) (Math.sin(2 * Math.PI * nt[0] * s) * env * 9000);
                    }
                }
                final AudioTrack at = new AudioTrack.Builder()
                        .setAudioAttributes(new android.media.AudioAttributes.Builder()
                                .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                        .setAudioFormat(new AudioFormat.Builder()
                                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                                .setSampleRate(sr)
                                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                        .setBufferSizeInBytes(n * 2)
                        .setTransferMode(AudioTrack.MODE_STATIC).build();
                at.write(buf, 0, n);
                at.play();
                new Handler(Looper.getMainLooper()).postDelayed(at::release, 1500);
                return "ok";
            } catch (Exception e) {
                return "error: " + e.getMessage();
            }
        }

        @JavascriptInterface
        public String speak(String text) {
            if (!ttsReady || tts == null) {
                if (ttsTry >= ENGINES.length) {
                    return "no speech engine (status " + ttsStatus + "). Install or enable Speech Services by Google";
                }
                return "voice engine starting, try again in a few seconds";
            }
            int r = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "greet");
            return r == TextToSpeech.SUCCESS ? "ok" : "error " + r;
        }

        @JavascriptInterface
        public String saveCsv(String fileName, String csv) {
            String msg;
            try {
                byte[] data = csv.getBytes(StandardCharsets.UTF_8);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                    values.put(MediaStore.Downloads.MIME_TYPE, "text/csv");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) throw new Exception("Could not create file");
                    try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                        os.write(data);
                    }
                    msg = "Saved to Downloads folder: " + fileName;
                } else {
                    File dir = getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS);
                    if (dir != null && !dir.exists()) dir.mkdirs();
                    File out = new File(dir, fileName);
                    try (FileOutputStream fos = new FileOutputStream(out)) {
                        fos.write(data);
                    }
                    msg = "Saved to: " + out.getAbsolutePath();
                }
            } catch (Exception e) {
                msg = "Export failed: " + e.getMessage();
            }
            final String toast = msg;
            runOnUiThread(() -> Toast.makeText(MainActivity.this, toast, Toast.LENGTH_LONG).show());
            return msg;
        }
    }
}
