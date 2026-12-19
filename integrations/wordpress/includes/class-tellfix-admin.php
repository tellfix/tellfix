<?php
/**
 * Settings > Tellfix: the settings page, built on the Settings API, with no
 * script or style of its own beyond what WordPress's admin already loads.
 *
 * @package Tellfix
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * The settings page, its link on the Plugins screen, and the notice that
 * says nothing loads until a key is saved.
 */
final class Tellfix_Admin {

	/** The settings page's slug, and the Settings API group. */
	const PAGE = 'tellfix';

	/**
	 * Hooks the page in.
	 *
	 * @param string $basename The plugin's basename, for its row on the Plugins screen.
	 * @return void
	 */
	public static function register( $basename ) {
		add_action( 'admin_init', array( __CLASS__, 'register_settings' ) );
		add_action( 'admin_menu', array( __CLASS__, 'add_page' ) );
		add_action( 'admin_notices', array( __CLASS__, 'notice_without_key' ) );
		add_filter( 'plugin_action_links_' . $basename, array( __CLASS__, 'action_links' ) );
	}

	/**
	 * The option, its sections and fields.
	 *
	 * @return void
	 */
	public static function register_settings() {
		register_setting(
			self::PAGE,
			Tellfix_Settings::OPTION,
			array(
				'type'              => 'array',
				'sanitize_callback' => array( 'Tellfix_Settings', 'sanitize' ),
				'default'           => Tellfix_Settings::defaults(),
				'show_in_rest'      => false,
			)
		);

		add_settings_section( 'tellfix_project', __( 'Project', 'tellfix' ), array( __CLASS__, 'project_intro' ), self::PAGE );
		self::field( 'project_key', __( 'Project key', 'tellfix' ), 'tellfix_project', 'tellfix-project-key' );
		self::field( 'origin', __( 'This site', 'tellfix' ), 'tellfix_project' );

		add_settings_section( 'tellfix_widget', __( 'Widget', 'tellfix' ), '__return_false', self::PAGE );
		self::field( 'position', __( 'Position', 'tellfix' ), 'tellfix_widget', 'tellfix-position' );
		self::field( 'theme', __( 'Theme', 'tellfix' ), 'tellfix_widget', 'tellfix-theme' );
		self::field( 'button', __( 'Button', 'tellfix' ), 'tellfix_widget' );
		self::field( 'feature_requests', __( 'Feature requests', 'tellfix' ), 'tellfix_widget' );

		add_settings_section( 'tellfix_visibility', __( 'Who sees it, and where', 'tellfix' ), '__return_false', self::PAGE );
		self::field( 'audience', __( 'Who', 'tellfix' ), 'tellfix_visibility' );
		self::field( 'where', __( 'Where', 'tellfix' ), 'tellfix_visibility' );
		self::field( 'exclude', __( 'Never on', 'tellfix' ), 'tellfix_visibility', 'tellfix-exclude' );

		add_settings_section( 'tellfix_users', __( 'Signed-in users', 'tellfix' ), '__return_false', self::PAGE );
		self::field( 'identify', __( 'Name and email', 'tellfix' ), 'tellfix_users' );
	}

	/**
	 * Adds one field, drawn by the render_<name>() method.
	 *
	 * @param string $name    The field.
	 * @param string $title   Its label.
	 * @param string $section Its section.
	 * @param string $label_for The input's id, when there is one input to label.
	 * @return void
	 */
	private static function field( $name, $title, $section, $label_for = '' ) {
		add_settings_field(
			'tellfix_' . $name,
			$title,
			array( __CLASS__, 'render_' . $name ),
			self::PAGE,
			$section,
			'' === $label_for ? array() : array( 'label_for' => $label_for )
		);
	}

	/**
	 * Settings > Tellfix.
	 *
	 * @return void
	 */
	public static function add_page() {
		add_options_page( __( 'Tellfix', 'tellfix' ), __( 'Tellfix', 'tellfix' ), 'manage_options', self::PAGE, array( __CLASS__, 'render_page' ) );
	}

	/**
	 * A "Settings" link in the plugin's row on the Plugins screen.
	 *
	 * @param string[] $links The row's links.
	 * @return string[]
	 */
	public static function action_links( $links ) {
		$url = admin_url( 'options-general.php?page=' . self::PAGE );
		array_unshift( $links, '<a href="' . esc_url( $url ) . '">' . esc_html__( 'Settings', 'tellfix' ) . '</a>' );
		return $links;
	}

	/**
	 * On the Plugins screen, until a key is saved: the widget is not loading yet.
	 *
	 * @return void
	 */
	public static function notice_without_key() {
		$screen = function_exists( 'get_current_screen' ) ? get_current_screen() : null;
		if ( ! $screen || 'plugins' !== $screen->id || ! current_user_can( 'manage_options' ) ) {
			return;
		}
		if ( Tellfix_Settings::has_key( Tellfix_Settings::get() ) ) {
			return;
		}
		printf(
			'<div class="notice notice-info"><p>%s <a href="%s">%s</a></p></div>',
			esc_html__( 'Tellfix loads nothing until you add your project key.', 'tellfix' ),
			esc_url( admin_url( 'options-general.php?page=' . self::PAGE ) ),
			esc_html__( 'Add it in Settings > Tellfix.', 'tellfix' )
		);
	}

	/**
	 * This site's origin, as browsers send it with each report: scheme, host
	 * and a port when there is one.
	 *
	 * @return string
	 */
	public static function site_origin() {
		$parts = wp_parse_url( home_url() );
		if ( ! is_array( $parts ) || empty( $parts['scheme'] ) || empty( $parts['host'] ) ) {
			return '';
		}
		$origin = strtolower( $parts['scheme'] . '://' . $parts['host'] );
		if ( ! empty( $parts['port'] ) ) {
			$origin .= ':' . (int) $parts['port'];
		}
		return $origin;
	}

	/**
	 * The page.
	 *
	 * @return void
	 */
	public static function render_page() {
		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}
		?>
		<div class="wrap">
			<h1><?php echo esc_html( get_admin_page_title() ); ?></h1>
			<form action="options.php" method="post">
				<?php
				settings_fields( self::PAGE );
				do_settings_sections( self::PAGE );
				submit_button();
				?>
			</form>
		</div>
		<?php
	}

	/**
	 * Above the project fields.
	 *
	 * @return void
	 */
	public static function project_intro() {
		printf(
			'<p>%s</p>',
			esc_html__( 'Tellfix adds a widget to your pages that visitors use to report a bug or suggest a feature. Each report arrives in your Tellfix project with a screenshot or recording of the page, the browser and the console errors. Nothing loads until a project key is saved here.', 'tellfix' )
		);
	}

	/**
	 * The name attribute of a setting's input.
	 *
	 * @param string $key The setting.
	 * @return string
	 */
	private static function name( $key ) {
		return Tellfix_Settings::OPTION . '[' . $key . ']';
	}

	/**
	 * A line of help under a field.
	 *
	 * @param string $text Already-translated, plain text.
	 * @return void
	 */
	private static function help( $text ) {
		echo '<p class="description">' . esc_html( $text ) . '</p>';
	}

	/**
	 * The project key.
	 *
	 * @return void
	 */
	public static function render_project_key() {
		$settings = Tellfix_Settings::get();
		printf(
			'<input type="text" id="tellfix-project-key" class="regular-text code" name="%s" value="%s" placeholder="pk_..." pattern="pk_[A-Za-z0-9_\-]+" autocomplete="off" spellcheck="false" />',
			esc_attr( self::name( 'project_key' ) ),
			esc_attr( $settings['project_key'] )
		);
		printf(
			'<p class="description">%s <a href="%s" target="_blank" rel="noopener noreferrer">%s</a></p>',
			esc_html__( 'In the Tellfix dashboard, open your project\'s Settings: the key is under Project key. It is public by design, since it ships in your pages.', 'tellfix' ),
			esc_url( Tellfix_Settings::DASHBOARD_URL ),
			esc_html__( 'Open the dashboard', 'tellfix' )
		);
	}

	/**
	 * This site's origin, and what to do with it in the dashboard.
	 *
	 * @return void
	 */
	public static function render_origin() {
		$origin = self::site_origin();
		printf( '<code>%s</code>', esc_html( $origin ) );
		printf(
			'<p class="description">%s <a href="%s" target="_blank" rel="noopener noreferrer">%s</a></p>',
			esc_html__( 'If your project lists any domains under Settings > Domains in the Tellfix dashboard, add this one there, or every report sent from this site is refused. A project with no domains listed takes reports from any site.', 'tellfix' ),
			esc_url( Tellfix_Settings::DASHBOARD_URL ),
			esc_html__( 'Open the dashboard', 'tellfix' )
		);
	}

	/**
	 * Which corner the button sits in.
	 *
	 * @return void
	 */
	public static function render_position() {
		$labels = array(
			'bottom-right' => __( 'Bottom right', 'tellfix' ),
			'bottom-left'  => __( 'Bottom left', 'tellfix' ),
			'top-right'    => __( 'Top right', 'tellfix' ),
			'top-left'     => __( 'Top left', 'tellfix' ),
		);
		self::select( 'position', 'tellfix-position', $labels );
	}

	/**
	 * Dark, light, or the visitor's system setting.
	 *
	 * @return void
	 */
	public static function render_theme() {
		$labels = array(
			'dark'   => __( 'Dark', 'tellfix' ),
			'light'  => __( 'Light', 'tellfix' ),
			'system' => __( 'Follow the visitor\'s system setting', 'tellfix' ),
		);
		self::select( 'theme', 'tellfix-theme', $labels );
	}

	/**
	 * A select over a fixed set of values.
	 *
	 * @param string                $key    The setting.
	 * @param string                $id     The select's id.
	 * @param array<string, string> $labels Values and their labels.
	 * @return void
	 */
	private static function select( $key, $id, $labels ) {
		$settings = Tellfix_Settings::get();
		printf( '<select id="%s" name="%s">', esc_attr( $id ), esc_attr( self::name( $key ) ) );
		foreach ( $labels as $value => $label ) {
			printf( '<option value="%s"%s>%s</option>', esc_attr( $value ), selected( $settings[ $key ], $value, false ), esc_html( $label ) );
		}
		echo '</select>';
	}

	/**
	 * Our floating button, or the site's own.
	 *
	 * @return void
	 */
	public static function render_button() {
		$settings = Tellfix_Settings::get();
		$choices  = array(
			'floating' => __( 'The Tellfix button, floating in a corner', 'tellfix' ),
			'own'      => __( 'My own button, and no floating one', 'tellfix' ),
		);
		echo '<fieldset><legend class="screen-reader-text">' . esc_html__( 'Button', 'tellfix' ) . '</legend>';
		foreach ( $choices as $value => $label ) {
			printf(
				'<label><input type="radio" name="%s" value="%s"%s /> %s</label><br />',
				esc_attr( self::name( 'button' ) ),
				esc_attr( $value ),
				checked( $settings['button'], $value, false ),
				esc_html( $label )
			);
		}
		echo '</fieldset>';
		printf(
			'<p><label for="tellfix-mount">%s</label><br /><input type="text" id="tellfix-mount" class="regular-text code" name="%s" value="%s" placeholder="#report-bug" /></p>',
			esc_html__( 'CSS selector of your button (optional)', 'tellfix' ),
			esc_attr( self::name( 'mount' ) ),
			esc_attr( $settings['mount'] )
		);
		self::help( __( 'With your own button, the widget opens when that element is clicked. Any link or button with a data-tellfix attribute opens it too, with either choice.', 'tellfix' ) );
	}

	/**
	 * Whether visitors can suggest features as well as report bugs.
	 *
	 * @return void
	 */
	public static function render_feature_requests() {
		self::checkbox( 'feature_requests', __( 'Let visitors suggest a feature, as well as report a bug', 'tellfix' ) );
	}

	/**
	 * A checkbox for a true or false setting.
	 *
	 * @param string $key   The setting.
	 * @param string $label Its label.
	 * @return void
	 */
	private static function checkbox( $key, $label ) {
		$settings = Tellfix_Settings::get();
		printf(
			'<label><input type="checkbox" name="%s" value="1"%s /> %s</label>',
			esc_attr( self::name( $key ) ),
			checked( (bool) $settings[ $key ], true, false ),
			esc_html( $label )
		);
	}

	/**
	 * Everyone, signed-in users, or chosen roles.
	 *
	 * @return void
	 */
	public static function render_audience() {
		$settings = Tellfix_Settings::get();
		$choices  = array(
			'everyone'  => __( 'Everyone', 'tellfix' ),
			'logged_in' => __( 'Signed-in users only', 'tellfix' ),
			'roles'     => __( 'Only these roles:', 'tellfix' ),
		);
		echo '<fieldset><legend class="screen-reader-text">' . esc_html__( 'Who', 'tellfix' ) . '</legend>';
		foreach ( $choices as $value => $label ) {
			printf(
				'<label><input type="radio" name="%s" value="%s"%s /> %s</label><br />',
				esc_attr( self::name( 'audience' ) ),
				esc_attr( $value ),
				checked( $settings['audience'], $value, false ),
				esc_html( $label )
			);
		}
		echo '<div style="margin: 4px 0 0 24px;">';
		foreach ( wp_roles()->get_names() as $role => $name ) {
			printf(
				'<label><input type="checkbox" name="%s[]" value="%s"%s /> %s</label><br />',
				esc_attr( self::name( 'roles' ) ),
				esc_attr( $role ),
				checked( in_array( $role, (array) $settings['roles'], true ), true, false ),
				esc_html( translate_user_role( $name ) )
			);
		}
		echo '</div></fieldset>';
		self::help( __( 'Roles suit a staging site that clients review: only they and your team see the widget. With no role ticked, nobody does.', 'tellfix' ) );
	}

	/**
	 * The site, wp-admin, or both.
	 *
	 * @return void
	 */
	public static function render_where() {
		echo '<fieldset><legend class="screen-reader-text">' . esc_html__( 'Where', 'tellfix' ) . '</legend>';
		self::checkbox( 'front_end', __( 'On the site', 'tellfix' ) );
		echo '<br />';
		self::checkbox( 'admin_area', __( 'In the admin area, so editors can report problems there too', 'tellfix' ) );
		echo '</fieldset>';
	}

	/**
	 * Pages the widget never loads on.
	 *
	 * @return void
	 */
	public static function render_exclude() {
		$settings = Tellfix_Settings::get();
		printf(
			'<textarea id="tellfix-exclude" class="large-text code" rows="4" name="%s" placeholder="%s">%s</textarea>',
			esc_attr( self::name( 'exclude' ) ),
			esc_attr( "42\n/checkout\n/members/*" ),
			esc_textarea( implode( "\n", (array) $settings['exclude'] ) )
		);
		self::help( __( 'One a line: a post or page ID, or a path as it appears after your domain. A path ending in * covers everything under it. Applies to the site, not the admin area.', 'tellfix' ) );
	}

	/**
	 * Whether reports say which signed-in user sent them, and the warning
	 * that goes with it.
	 *
	 * @return void
	 */
	public static function render_identify() {
		self::checkbox( 'identify', __( 'Send the signed-in user\'s name and email with their reports', 'tellfix' ) );
		self::help( __( 'Off by default. When on, a line after the widget\'s tag tells it who is signed in, and Tellfix stores their name and email with each report they send.', 'tellfix' ) );
		printf(
			'<p class="description"><strong>%s</strong> %s</p>',
			esc_html__( 'Page caches:', 'tellfix' ),
			esc_html__( 'a cache that served one signed-in user\'s page to another would hand over this line too, and their reports would carry the wrong name. Most caching plugins skip signed-in users by default; check that yours does before you turn this on.', 'tellfix' )
		);
	}
}
