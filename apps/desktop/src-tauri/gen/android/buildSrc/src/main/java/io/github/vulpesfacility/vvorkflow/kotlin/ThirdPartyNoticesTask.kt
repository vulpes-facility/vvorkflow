import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.OutputFile
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.process.ExecOperations
import org.gradle.work.DisableCachingByDefault

/**
 * Writes the third-party notices of the Android app again, with the
 * libraries of the APK (docs/conventions/release.md, "Third-party notices"):
 * it gives third-party/notices.mjs the Licensee report of the runtime
 * classpath and the file of each library. It runs before Gradle builds the
 * Rust library, which embeds the notices, and merges the assets of the APK.
 */
@DisableCachingByDefault(because = "It writes the notices into the web bundle and the assets")
abstract class ThirdPartyNoticesTask : DefaultTask() {
    /** The Licensee report of the runtime classpath of the variant. */
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val report: RegularFileProperty

    /** Each library as `group:name:version`, a tab, and its file. */
    @get:Input
    abstract val libraries: ListProperty<String>

    /** The path of third-party/notices.mjs. */
    @get:Input
    abstract val script: Property<String>

    /** The list of the libraries, for the script. */
    @get:OutputFile
    abstract val list: RegularFileProperty

    @get:Inject
    abstract val exec: ExecOperations

    @TaskAction
    fun write() {
        val file = list.get().asFile
        file.writeText(libraries.get().joinToString("\n", postfix = "\n"))
        exec.exec {
            commandLine(
                "node",
                script.get(),
                "android",
                "--gradle",
                report.get().asFile.path,
                "--libraries",
                file.path,
            )
        }
    }
}
